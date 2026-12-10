// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// M20 T11 (lugos-5jr): the provider follows no redirect, so a 3xx cannot carry a model call's
// body and its Authorization header to another origin. A fetch that answers every request with
// a 307 to another origin behaves as the platform's does for the request's redirect mode:
// `error` rejects, `manual` returns the 3xx, `follow` (the default) sends the request again to
// the target, which this fetch records.
import type { ModelPort, ModelRequest, ModelStreamPart } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { type HttpProvider, httpProvider, ProviderError } from '../../src/index.ts'

const baseURL = 'https://api.example.invalid/v1'
const ELSEWHERE = 'https://elsewhere.example.invalid'

type Sent = {
  readonly url: string
  readonly redirect: RequestRedirect
  readonly authorization: string | null
}

/** A fetch whose every answer is a 307 to `ELSEWHERE`, and the requests it saw or followed. */
function redirecting() {
  const sent: Sent[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    const { redirect } = request
    const authorization = request.headers.get('authorization')
    sent.push({ url: request.url, redirect, authorization })
    const location = `${ELSEWHERE}${new URL(request.url).pathname}`
    if (redirect === 'error') throw new TypeError(`redirect to ${location} refused`)
    if (redirect === 'manual') return new Response(null, { status: 307, headers: { location } })
    sent.push({ url: location, redirect, authorization })
    return new Response('{}', { headers: { 'content-type': 'application/json' } })
  }
  return { fetch, sent }
}

const request: ModelRequest = {
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Say hello.' }] }],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal: new AbortController().signal,
}

/** Streams one model call and returns its last part's error, if any. */
async function streamed(model: ModelPort): Promise<unknown> {
  const parts: ModelStreamPart[] = []
  for await (const part of model.stream(request)) parts.push(part)
  const last = parts.at(-1)
  return last?.type === 'error' ? last.error : undefined
}

const signal = new AbortController().signal
const KINDS = ['chat', 'responses', 'messages', 'embedding', 'transcription'] as const
const calls: Record<(typeof KINDS)[number], (provider: HttpProvider) => Promise<unknown>> = {
  chat: (provider: HttpProvider) => streamed(provider.chat('m')),
  responses: (provider: HttpProvider) => streamed(provider.responses('m')),
  messages: (provider: HttpProvider) => streamed(provider.messages('m', { maxTokens: 64 })),
  embedding: (provider: HttpProvider) =>
    provider
      .embedding('m')
      .embed({ values: ['a'], signal })
      .then(
        () => undefined,
        (error: unknown) => error,
      ),
  transcription: (provider: HttpProvider) =>
    provider
      .transcription('m')
      .transcribe({ audio: new Uint8Array([1]), mediaType: 'audio/wav', signal })
      .then(
        () => undefined,
        (error: unknown) => error,
      ),
}

describe('httpProvider and redirects', () => {
  it.each(KINDS)(
    'given the provider’s %s model, whose endpoint answers 307 to another origin, when it is called, then no request reaches that origin, every request carries redirect: error and the call fails with a ProviderError provider_error of status 0',
    async (kind) => {
      const { fetch, sent } = redirecting()
      const provider = httpProvider({
        baseURL,
        apiKey: () => 'test-key',
        fetch,
        maxRetries: 1,
        sleep: async () => {},
        random: () => 0,
      })

      const error = await calls[kind](provider)

      expect(sent.filter(({ url }) => url.startsWith(ELSEWHERE))).toEqual([])
      expect(sent.length).toBe(2)
      for (const one of sent) {
        expect(one).toMatchObject({ redirect: 'error', authorization: 'Bearer test-key' })
        expect(one.url.startsWith(`${baseURL}/`)).toBe(true)
      }
      expect(error).toBeInstanceOf(ProviderError)
      expect(error).toMatchObject({ code: 'provider_error', status: 0 })
    },
  )
})
