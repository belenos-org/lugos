// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// User task: stop waiting for an endpoint that went silent. lugos sets no time limit by default:
// a model call waits until its signal aborts (ADR 0022, amended on 11 December 2026). Opt in with
// `timeoutMs`, the longest wait for the response headers of each attempt, and `idleTimeoutMs`,
// the longest gap between two chunks of a streamed reply. Either ends the attempt as a retryable
// `ProviderError` with status 0; a silent attempt is retried like a network error. The provider's
// `sleep` measures both, so a test drives them without a clock. A deadline for the whole run is
// the run's signal: `AbortSignal.timeout(ms)`. Reference: the package README, "Time limits".
import { defineAgent, type ModelRequest, type ModelStreamPart } from '@lugos/core'
import { type Fetch, httpProvider, ProviderError } from '@lugos/provider-http'
import { describe, expect, it } from 'vitest'

const baseURL = 'https://inference.example.com/v1'
const encoder = new TextEncoder()
const delta = (text: string) =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`

const request: ModelRequest = {
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Say hello.' }] }],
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

/** An endpoint that never answers: its promise settles only when the request's signal aborts. */
function silent() {
  const signals: AbortSignal[] = []
  const fetch: Fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      const signal = init?.signal
      if (signal === undefined || signal === null) return
      signals.push(signal)
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  return { fetch, signals }
}

/** An endpoint that sends the headers and one text delta, then goes silent. */
function stalled() {
  let cancelled = 0
  const fetch: Fetch = async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(delta('Hel')))
        },
        cancel() {
          cancelled += 1
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    )
  return { fetch, cancelled: () => cancelled }
}

/** A `sleep` that records each wait and ends it at once, as a timer that has run out. */
function instant() {
  const waits: number[] = []
  const sleep = async (ms: number) => {
    waits.push(ms)
  }
  return { sleep, waits }
}

describe('bound a model call in time', () => {
  it('given timeoutMs and an endpoint that never sends its headers, when a model call runs, then each attempt is cut after timeoutMs and retried, and the model call ends with a retryable ProviderError of status 0', async () => {
    const endpoint = silent()
    const clock = instant()
    const model = httpProvider({
      baseURL,
      fetch: endpoint.fetch,
      maxRetries: 1,
      random: () => 0,
      sleep: clock.sleep,
      timeoutMs: 30_000,
    }).chat('m')

    const parts = await drain(model.stream(request))

    // Two attempts, each cut: the wait of 30 s, the backoff of 0.5 s, then 30 s again.
    expect(endpoint.signals).toHaveLength(2)
    expect(endpoint.signals.every((signal) => signal.aborted)).toBe(true)
    expect(clock.waits).toEqual([30_000, 500, 30_000])
    expect(parts).toHaveLength(1)
    const error = parts[0]?.type === 'error' ? parts[0].error : undefined
    expect(error).toBeInstanceOf(ProviderError)
    expect(error).toMatchObject({
      code: 'provider_error',
      status: 0,
      retryable: true,
      message: 'Timed out: no response within 30000 ms',
    })
    expect(parts[0]).toMatchObject({ requestSent: true })
  })

  it('given idleTimeoutMs and a reply that stops after its first chunk, when a model call runs, then the text that came is kept, the body is cancelled, and the model call ends with a retryable ProviderError of status 0', async () => {
    const endpoint = stalled()
    const clock = instant()
    const model = httpProvider({
      baseURL,
      fetch: endpoint.fetch,
      sleep: clock.sleep,
      idleTimeoutMs: 10_000,
    }).chat('m')

    const parts = await drain(model.stream(request))

    expect(parts[0]).toEqual({ type: 'text-delta', delta: 'Hel' })
    expect(parts).toHaveLength(2)
    const error = parts[1]?.type === 'error' ? parts[1].error : undefined
    expect(error).toBeInstanceOf(ProviderError)
    expect(error).toMatchObject({
      code: 'provider_error',
      status: 0,
      retryable: true,
      message: 'Timed out: no data for 10000 ms',
    })
    expect(endpoint.cancelled()).toBe(1)
    expect(clock.waits).toEqual([10_000, 10_000])
  })

  it('given both limits and an endpoint that answers in time, when a model call runs, then the reply is read whole and every wait is ended', async () => {
    const ended: AbortSignal[] = []
    const model = httpProvider({
      baseURL,
      fetch: async () =>
        new Response(`${delta('Hello')}${delta('.')}data: [DONE]\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        }),
      // A timer that only its signal ends: the reply always comes first.
      sleep: (_ms, signal) =>
        new Promise((_resolve, reject) => {
          ended.push(signal)
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        }),
      timeoutMs: 30_000,
      idleTimeoutMs: 10_000,
    }).chat('m')

    const parts = await drain(model.stream(request))

    expect(parts.filter((part) => part.type === 'text-delta')).toEqual([
      { type: 'text-delta', delta: 'Hello' },
      { type: 'text-delta', delta: '.' },
    ])
    expect(parts.at(-1)).toMatchObject({ type: 'finish' })
    expect(ended.length).toBeGreaterThan(1)
    expect(ended.every((signal) => signal.aborted)).toBe(true)
  })

  it('given a limit that is not a positive number, when the provider is configured, then it throws a configuration error naming the option', () => {
    expect(() => httpProvider({ baseURL, timeoutMs: 0 })).toThrow(
      'httpProvider: timeoutMs must be a positive number of milliseconds',
    )
    expect(() => httpProvider({ baseURL, idleTimeoutMs: Number.NaN })).toThrow(
      'httpProvider: idleTimeoutMs must be a positive number of milliseconds',
    )
  })

  it('given a run with a deadline signal, when the endpoint never answers and no limit is set, then the run ends with stop reason aborted at the deadline', async () => {
    const agent = defineAgent({
      name: 'assistant',
      model: httpProvider({ baseURL, fetch: silent().fetch }).chat('m'),
      budget: { maxSteps: 2 },
    })

    const result = await agent.run('Say hello.', { signal: AbortSignal.timeout(20) }).result

    expect(result.stopReason).toBe('aborted')
  })
})
