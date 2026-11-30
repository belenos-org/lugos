// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Credential resolution at the edges: retries after a sent attempt, invalid values, other ports.
import { fileURLToPath } from 'node:url'
import type { ModelRequest, ModelStreamPart } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import { recordReplay } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { openAICompatible, ProviderError } from '../../src/index.ts'

const baseURL = 'https://api.example.invalid/v1'
const chatModel = 'mistral-small-3.2-24b-instruct-2506'
const signal = new AbortController().signal

/** A fetch over the cassettes in `test/cassettes/<name>` that records the headers it was sent. */
function cassettes(name: string) {
  const replay = recordReplay({
    dir: fileURLToPath(new URL(`../cassettes/${name}`, import.meta.url)),
    mode: 'replay',
  })
  const sent: Headers[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    sent.push(request.headers)
    return replay(request)
  }
  return { fetch, sent }
}

const request: ModelRequest = {
  messages: [
    { role: 'system', content: 'You are terse.' },
    { role: 'user', content: [{ type: 'text', text: 'Say hello.' }] },
  ],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal,
}

async function collect(stream: AsyncIterable<ModelStreamPart>): Promise<ModelStreamPart[]> {
  const parts: ModelStreamPart[] = []
  for await (const part of stream) parts.push(part)
  return parts
}

describe('credential failures', () => {
  it('marks a failure on a retry after a sent attempt as sent, and does not retry it', async () => {
    let reads = 0
    const { fetch, sent } = cassettes('auth-retry-503')
    const chat = openAICompatible({
      baseURL,
      apiKey: () => (++reads === 1 ? 'first' : ''),
      fetch,
      sleep: async () => {},
    }).chat(chatModel)
    const parts = await collect(chat.stream(request))
    expect(sent).toHaveLength(1)
    expect(parts).toHaveLength(1)
    expect(parts[0]).toMatchObject({
      type: 'error',
      requestSent: true,
      error: { code: 'credentials_unavailable', retryable: false, status: 0 },
    })
  })

  it('never puts a header value in the message, and keeps the cause', async () => {
    const failing: readonly (() => unknown)[] = [
      () => ({ 'x-tenant': 'secret-value\nwith a line break' }),
      () => ({ 'x-tenant': 42 }),
      async () => {
        throw new Error('secret-value is gone')
      },
      () => 'not headers',
    ]
    for (const headers of failing) {
      const { fetch, sent } = cassettes('chat-text-final-usage')
      // @ts-expect-error these callbacks return invalid headers.
      const chat = openAICompatible({ baseURL, headers, fetch }).chat(chatModel)
      const [part] = await collect(chat.stream(request))
      expect(part).toMatchObject({ type: 'error', requestSent: false })
      const error = part?.type === 'error' ? part.error : undefined
      expect(error).toBeInstanceOf(ProviderError)
      expect(error).toMatchObject({ code: 'credentials_unavailable' })
      expect(error instanceof Error && error.message).not.toContain('secret-value')
      expect(error instanceof Error && error.cause).toBeInstanceOf(Error)
      expect(sent).toHaveLength(0)
    }
  })

  it('rejects embed with the credential failure, sending nothing', async () => {
    const { fetch, sent } = cassettes('embeddings')
    const model = openAICompatible({ baseURL, fetch }).embedding('bge-multilingual-gemma2', {
      apiKey: async () => {
        throw new Error('no token')
      },
    })
    await expect(model.embed({ values: ['first'], signal })).rejects.toMatchObject({
      code: 'credentials_unavailable',
    })
    expect(sent).toHaveLength(0)
  })
})

describe('per-model credentials and adapter headers', () => {
  it('apply to embedding and transcription, and keep the adapter content type and accept', async () => {
    const embeddings = cassettes('embeddings')
    const provider = openAICompatible({
      baseURL,
      apiKey: () => 'app',
      headers: { 'content-type': 'text/plain', accept: 'text/html' },
      fetch: embeddings.fetch,
    })
    await provider
      .embedding('bge-multilingual-gemma2', { apiKey: () => 'mine' })
      .embed({ values: ['first', 'second', 'third'], dimensions: 3, signal })
    expect(embeddings.sent[0]?.get('authorization')).toBe('Bearer mine')
    expect(embeddings.sent[0]?.get('content-type')).toBe('application/json')
    expect(embeddings.sent[0]?.get('accept')).toBe('application/json')

    const audio = cassettes('transcription-text')
    await openAICompatible({
      baseURL,
      headers: { 'Content-Type': 'text/plain' },
      fetch: audio.fetch,
    })
      .transcription('whisper-large-v3', { headers: async () => ({ 'x-api-key': 'k' }) })
      .transcribe({
        audio: new TextEncoder().encode('RIFF fake audio WAVE'),
        mediaType: 'audio/mpeg',
        signal,
      })
    expect(audio.sent[0]?.get('x-api-key')).toBe('k')
    expect(audio.sent[0]?.has('authorization')).toBe(false)
    expect(audio.sent[0]?.get('content-type')).toMatch(/^multipart\/form-data; boundary=/)

    const chat = cassettes('chat-text-final-usage')
    await collect(openAICompatible({ baseURL, fetch: chat.fetch }).chat(chatModel).stream(request))
    expect(chat.sent[0]?.get('accept')).toBe('text/event-stream')
  })

  it('rejects credential options of the wrong type, for the provider and for a model', () => {
    // @ts-expect-error headers must be an object or a function.
    expect(() => openAICompatible({ baseURL, headers: 'x-api-key: k' })).toThrow(LugosConfigError)
    const provider = openAICompatible({ baseURL })
    // @ts-expect-error a model's apiKey must be a function.
    expect(() => provider.chat(chatModel, { apiKey: 'k' })).toThrow(LugosConfigError)
    // @ts-expect-error a model's headers must be an object or a function.
    expect(() => provider.embedding('e', { headers: 1 })).toThrow(LugosConfigError)
  })
})
