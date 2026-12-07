// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// User task: tell why a model call failed, and act on it. A `ProviderError` says whether the
// context overflowed (`context_overflow`), a rate limit was hit (`rate_limited`), a quota or
// spend limit is spent (`quota_exceeded`) or the service is overloaded (`overloaded`), with
// `retryable` telling whether a later attempt may succeed. Guide: the provider-http README,
// "Error codes".
import { defineAgent, type ModelRequest, type ModelStreamPart } from '@lugos/core'
import { type Fetch, httpProvider, ProviderError } from '@lugos/provider-http'
import { describe, expect, it } from 'vitest'

const baseURL = 'https://inference.example.com/v1'
const failure = (status: number, error: object, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error }), { status, headers })

/** An endpoint giving the same answer to every request, and counting them. */
function answering(answer: () => Response) {
  let requests = 0
  const fetch: Fetch = async () => {
    requests += 1
    return answer()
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

async function lastError(stream: AsyncIterable<ModelStreamPart>) {
  let last: ModelStreamPart | undefined
  for await (const part of stream) last = part
  return last?.type === 'error' ? last.error : undefined
}

describe('branch on why a model call failed', () => {
  it('given a spent quota, a rate limit and an overflowing prompt, when model calls run with maxRetries 2, then each error has its own code, only the rate limit is retried, and an agent run ends with the same code in run.error', async () => {
    const quota = answering(() =>
      failure(429, { message: 'You exceeded your current quota.', code: 'insufficient_quota' }),
    )
    const spent = await lastError(
      httpProvider({ baseURL, fetch: quota.fetch, maxRetries: 2 }).chat('m').stream(request),
    )
    expect(spent).toBeInstanceOf(ProviderError)
    expect(spent).toMatchObject({ code: 'quota_exceeded', retryable: false, status: 429 })
    expect(quota.requests()).toBe(1) // the user must act: retrying would not help

    const busy = answering(() =>
      failure(429, { message: 'Slow down.', code: 'rate_limit_exceeded' }),
    )
    const limited = await lastError(
      httpProvider({ baseURL, fetch: busy.fetch, maxRetries: 2, sleep: async () => {} })
        .chat('m')
        .stream(request),
    )
    expect(limited).toMatchObject({ code: 'rate_limited', retryable: true })
    expect(busy.requests()).toBe(3)

    const long = answering(() =>
      failure(400, { message: 'Too many tokens.', code: 'context_length_exceeded' }),
    )
    const agent = defineAgent({
      name: 'assistant',
      model: httpProvider({ baseURL, fetch: long.fetch }).chat('m'),
      budget: { maxSteps: 2 },
    })
    const result = await agent.run('Summarise this very long document.').result
    // Branch on the code: here, shorten the history and run again.
    expect(result.error?.code).toBe('context_overflow')
  })

  it('given a server error sent with x-should-retry: false, and a ProviderError built by an application with retryable: false, when they are read, then neither is retryable whatever the status', async () => {
    const final = answering(() =>
      failure(500, { message: 'Do not retry.' }, { 'x-should-retry': 'false' }),
    )
    const error = await lastError(
      httpProvider({ baseURL, fetch: final.fetch, maxRetries: 2 }).chat('m').stream(request),
    )
    expect(error).toMatchObject({ code: 'provider_error', status: 500, retryable: false })
    expect(final.requests()).toBe(1)

    // A model port of the application's own can raise the same error, with its own decision.
    const own = new ProviderError({
      code: 'overloaded',
      status: 529,
      message: 'Overloaded',
      retryable: false,
    })
    expect(own).toMatchObject({ code: 'overloaded', retryable: false })
  })
})
