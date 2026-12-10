// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// M20 T11 (lugos-5jr), M21 T12 (lugos-n7x, FR-PMD20): the provider follows no redirect, so a 3xx
// cannot carry a model call's body and its Authorization header to another origin, and a refused
// redirect fails as in the ports: one request, `provider_error` with the 3xx status, never
// retried. A fetch that answers every request with a 3xx to another origin behaves as the
// platform's does for the request's redirect mode: `error` rejects (Node, Bun, browsers; Workers
// before the 2026-12-22 compatibility date reject it before sending), `manual` returns the 3xx
// itself (Node, Bun, Workers) or an opaque redirect of status 0 (browsers), `follow` (the
// default) sends the request again to the target, which this fetch records.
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

/** The response a browser's fetch gives under `redirect: 'manual'`: status 0, no body. */
class OpaqueRedirect extends Response {
  override get type(): ResponseType {
    return 'opaqueredirect'
  }
  override get status(): number {
    return 0
  }
  override get ok(): boolean {
    return false
  }
}

/** What the endpoint answers: a 3xx with this body and headers, or, in a browser, opaque. */
type Answer = {
  readonly status: number
  readonly body?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly opaque?: boolean
}

/** A fetch whose every answer is `answer` to `ELSEWHERE`, and the requests it saw or followed. */
function redirecting(answer: Answer) {
  const sent: Sent[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    const { redirect } = request
    const authorization = request.headers.get('authorization')
    sent.push({ url: request.url, redirect, authorization })
    const location = `${ELSEWHERE}${new URL(request.url).pathname}`
    if (redirect === 'error') throw new TypeError(`redirect to ${location} refused`)
    if (redirect === 'manual') {
      if (answer.opaque) return new OpaqueRedirect(null)
      const headers = { ...answer.headers, location }
      return new Response(answer.body ?? null, { status: answer.status, headers })
    }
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

/** A 3xx body and headers that would make any other failure a retried rate limit. */
const RATE_LIMITED = {
  body: JSON.stringify({
    error: { message: 'Slow down', type: 'rate_limit_error', code: 'rate_limit_exceeded' },
  }),
  headers: { 'content-type': 'application/json', 'x-should-retry': 'true', 'retry-after': '0' },
}

const CASES = KINDS.flatMap((kind) =>
  [301, 302, 303, 307, 308].flatMap((status) => [
    { kind, status, label: 'an empty body', answer: { status } },
    { kind, status, label: 'a rate-limit body', answer: { ...RATE_LIMITED, status } },
  ]),
)

/**
 * Calls `kind` with `maxRetries` 1 against an endpoint answering `answer`, checks that one request
 * was sent, with `redirect: 'manual'`, and none to the other origin, and returns the failure.
 */
async function refused(kind: (typeof KINDS)[number], answer: Answer): Promise<unknown> {
  const { fetch, sent } = redirecting(answer)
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
  expect(sent.length).toBe(1)
  expect(sent[0]).toMatchObject({ redirect: 'manual', authorization: 'Bearer test-key' })
  expect(sent[0]?.url.startsWith(`${baseURL}/`)).toBe(true)
  return error
}

describe('httpProvider and redirects', () => {
  it.each(CASES)(
    'FR-PMD20: given the provider’s $kind model, whose endpoint answers $status with $label (x-should-retry: true where it has one) and a Location on another origin, with maxRetries 1, when it is called, then one request is sent with redirect: manual, none reaches that origin, and the call fails with a ProviderError provider_error of that status, not retryable',
    async ({ kind, status, answer }) => {
      const error = await refused(kind, answer)

      expect(error).toBeInstanceOf(ProviderError)
      expect(error).toMatchObject({ code: 'provider_error', status, retryable: false })
    },
  )

  it.each(KINDS)(
    'FR-PMD20: given the provider’s %s model in a browser, whose fetch answers an opaque redirect under redirect: manual, with maxRetries 1, when it is called, then one request is sent and the call fails with a ProviderError provider_error of status 0, not retryable',
    async (kind) => {
      const error = await refused(kind, { status: 307, opaque: true })

      expect(error).toBeInstanceOf(ProviderError)
      expect(error).toMatchObject({ code: 'provider_error', status: 0, retryable: false })
    },
  )
})
