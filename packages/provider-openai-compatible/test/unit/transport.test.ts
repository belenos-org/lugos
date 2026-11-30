// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The shell: configuration checks, ids, headers, network-error retries, aborts mid-stream, sleep.
import { fileURLToPath } from 'node:url'
import type { ModelRequest, ModelStreamPart } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import { recordReplay } from '@lugos/testing'
import { denyNetwork } from '@lugos/testing/deny-network'
import { describe, expect, it } from 'vitest'
import { openAICompatible, ProviderError } from '../../src/index.ts'
import { abortableSleep } from '../../src/transport/http.ts'

const baseURL = 'https://api.example.invalid/v1/'
const apiKey = () => 'test-key'
const replay = () =>
  recordReplay({
    dir: fileURLToPath(new URL('../cassettes/chat-text-final-usage', import.meta.url)),
    mode: 'replay',
  })

const request = (signal: AbortSignal): ModelRequest => ({
  messages: [
    { role: 'system', content: 'You are terse.' },
    { role: 'user', content: [{ type: 'text', text: 'Say hello.' }] },
  ],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal,
})

describe('openAICompatible configuration', () => {
  it('names models after the provider name', () => {
    expect(openAICompatible({ baseURL, apiKey, name: 'scaleway' }).chat('m').id).toBe('scaleway:m')
  })

  it.each([
    [{ baseURL: 'not a url', apiKey }],
    [{ baseURL, apiKey, maxRetries: -1 }],
    [{ baseURL, apiKey, maxRetries: 1.5 }],
    [{ baseURL, apiKey, name: '' }],
  ])('rejects an invalid configuration %#', (config) => {
    expect(() => openAICompatible(config)).toThrow(LugosConfigError)
  })

  it('rejects a key that is not a function and an empty model id', () => {
    // @ts-expect-error apiKey must be a function.
    expect(() => openAICompatible({ baseURL, apiKey: 'test-key' })).toThrow(LugosConfigError)
    expect(() => openAICompatible({ baseURL, apiKey }).chat('')).toThrow(LugosConfigError)
  })

  it('sends caller headers, which override its own', async () => {
    const seen: (string | null)[] = []
    const inner = replay()
    const chat = openAICompatible({
      baseURL,
      apiKey,
      headers: { 'x-trace': 'abc', authorization: 'Token other' },
      fetch: (input, init) => {
        const sent = new Request(input, init)
        seen.push(sent.headers.get('x-trace'), sent.headers.get('authorization'))
        return inner(sent)
      },
    }).chat('mistral-small-3.2-24b-instruct-2506')
    for await (const _ of chat.stream(request(new AbortController().signal))) {
      // drain
    }
    expect(seen).toEqual(['abc', 'Token other'])
  })
})

describe('chat transport', () => {
  it('retries a network error, then reports it as a ProviderError with status 0', async () => {
    const sleeps: number[] = []
    const chat = openAICompatible({
      baseURL,
      apiKey,
      maxRetries: 1,
      random: () => 0,
      sleep: async (ms) => {
        sleeps.push(ms)
      },
    }).chat('m')
    const scoped = denyNetwork()
    const parts: ModelStreamPart[] = []
    try {
      for await (const part of chat.stream(request(new AbortController().signal))) parts.push(part)
      expect(scoped.attempts).toHaveLength(2)
    } finally {
      scoped.restore()
    }
    expect(sleeps).toEqual([500])
    const failure = parts[0]?.type === 'error' ? parts[0].error : undefined
    expect(failure).toBeInstanceOf(ProviderError)
    expect(failure).toMatchObject({ status: 0, retryable: true })
  })

  it('rejects with the reason, and yields nothing more, when aborted mid-stream', async () => {
    const controller = new AbortController()
    const reason = new Error('enough')
    const chat = openAICompatible({ baseURL, apiKey, fetch: replay() }).chat(
      'mistral-small-3.2-24b-instruct-2506',
    )
    const parts: ModelStreamPart[] = []
    const reading = (async () => {
      for await (const part of chat.stream(request(controller.signal))) {
        parts.push(part)
        controller.abort(reason)
      }
    })()
    await expect(reading).rejects.toBe(reason)
    expect(parts).toEqual([{ type: 'text-delta', delta: 'Hello' }])
  })
})

describe('abortableSleep', () => {
  it('resolves after the delay', async () => {
    await expect(abortableSleep(0, new AbortController().signal)).resolves.toBeUndefined()
  })

  it('rejects with the reason when aborted before or during the wait', async () => {
    const before = new AbortController()
    before.abort('early')
    await expect(abortableSleep(10, before.signal)).rejects.toBe('early')
    const during = new AbortController()
    const waiting = abortableSleep(60_000, during.signal)
    during.abort('late')
    await expect(waiting).rejects.toBe('late')
  })
})
