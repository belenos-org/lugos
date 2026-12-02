// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-EP2 (ADR 0012, sections 4 and 6): one recording fetch behind providers that authenticate
// by a header of their own, by a key callback across a retry, by nothing at all, and by a
// signing fetch that sees the final body, provider data and the caller's `body` fields included.
import type { ModelPort, ModelRequest, ModelStreamPart } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { type HttpProviderConfig, httpProvider } from '../../src/index.ts'

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>
type Sent = { readonly url: string; readonly headers: Headers; readonly body: string }

const CHAT_STREAM = [
  'data: {"choices":[{"index":0,"delta":{"content":"Hi."},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
  'data: [DONE]\n\n',
].join('')
const RESPONSES_STREAM = [
  'data: {"type":"response.output_text.delta","output_index":0,"delta":"Hi."}\n\n',
  'data: {"type":"response.completed","response":{"output":[]}}\n\n',
].join('')

/** A fetch that answers with the next scripted status, 200 once the script is spent. */
function recording(statuses: number[]) {
  const sent: Sent[] = []
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    sent.push({ url: request.url, headers: request.headers, body: await request.text() })
    const status = statuses.shift() ?? 200
    if (status !== 200) return new Response('{}', { status })
    const body = request.url.includes('/responses') ? RESPONSES_STREAM : CHAT_STREAM
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  }
  return { fetch, sent }
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** A fetch that signs the body it is given, then passes the request on to `next`. */
function signing(next: Fetch) {
  const seen: string[] = []
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    const body = await request.text()
    seen.push(body)
    const headers = new Headers(request.headers)
    headers.set('x-body-sha256', await sha256(body))
    return next(request.url, { method: request.method, headers, body })
  }
  return { fetch, seen }
}

function provider(config: Omit<HttpProviderConfig, 'baseURL' | 'name' | 'sleep'>) {
  return httpProvider({
    baseURL: 'https://h.example.invalid/v1',
    name: 'p',
    sleep: async () => {},
    ...config,
  })
}

const request = (messages: ModelRequest['messages']): ModelRequest => ({
  messages,
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal: new AbortController().signal,
})
const hello = request([{ role: 'user', content: [{ type: 'text', text: 'Hello?' }] }])

async function collect(model: ModelPort, req: ModelRequest): Promise<ModelStreamPart[]> {
  const parts: ModelStreamPart[] = []
  for await (const part of model.stream(req)) parts.push(part)
  return parts
}

describe('FR-EP2 an endpoint whatever its credentials', () => {
  it("FR-EP2: given a recording fetch and providers with headers { 'api-key': 'k' } and no apiKey, with an apiKey callback giving t1 then t2 across a 503 and a retry, with no credential, and with a signing fetch, when each makes one model call, then the first request has api-key and no authorization, the retry carries Bearer t2, the third has no authorization, and the signing fetch sees the body that is sent, provider data and body fields included", async () => {
    const { fetch, sent } = recording([200, 503])
    const keys = ['t1', 't2']
    const keyed = provider({ fetch, headers: { 'api-key': 'k' } })
    const rotating = provider({ fetch, apiKey: () => keys.shift() ?? 'none' })
    const open = provider({ fetch })
    const signer = signing(fetch)
    const signed = provider({ fetch: signer.fetch })

    const ends = [
      await collect(keyed.chat('m'), hello),
      await collect(rotating.chat('m'), hello),
      await collect(open.chat('m'), hello),
    ].map((parts) => parts.at(-1)?.type)
    expect(ends).toEqual(['finish', 'finish', 'finish'])
    expect(sent).toHaveLength(4)
    const [first, attempt, retry, third] = sent
    expect(first?.headers.get('api-key')).toBe('k')
    expect(first?.headers.has('authorization')).toBe(false)
    expect(attempt?.headers.get('authorization')).toBe('Bearer t1')
    expect(retry?.headers.get('authorization')).toBe('Bearer t2')
    expect(retry?.headers.has('api-key')).toBe(false)
    expect(third?.headers.has('authorization')).toBe(false)
    expect(third?.headers.has('api-key')).toBe(false)

    // The signing fetch: an Open Responses model call that sends provider data back.
    const reasoning = {
      item: { type: 'reasoning', summary: [], encrypted_content: 'enc-1' },
      text: false,
      calls: 0,
    }
    const history = request([
      { role: 'user', content: [{ type: 'text', text: 'Weather?' }] },
      {
        role: 'assistant',
        content: [
          { type: 'provider-data', source: 'open-responses/p', data: reasoning },
          { type: 'text', text: 'Sunny.' },
        ],
      },
      { role: 'user', content: [{ type: 'text', text: 'And tomorrow?' }] },
    ])
    const model = signed.responses('m', { body: { safety_identifier: 's-1' } })
    expect((await collect(model, history)).at(-1)?.type).toBe('finish')

    expect(sent).toHaveLength(5)
    const received = sent[4]
    expect(signer.seen).toEqual([received?.body])
    expect(received?.headers.get('x-body-sha256')).toBe(await sha256(received?.body ?? ''))
    const body = JSON.parse(received?.body ?? '{}')
    expect(body).toMatchObject({ model: 'm', stream: true, safety_identifier: 's-1' })
    expect(body.input).toContainEqual({
      type: 'reasoning',
      summary: [],
      encrypted_content: 'enc-1',
    })
    expect(received?.headers.has('authorization')).toBe(false)
  })
})
