// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// User task: stop a model call when the user leaves or a deadline passes. The request's signal
// ends the model call at once, whether it is streaming, waiting before a retry, or not yet sent:
// iteration rejects with `signal.reason`, unwrapped, and an abort is never retried. Through an
// agent, the run's signal ends the run with stop reason `aborted`. Reference: the package README,
// "Behaviour of chat(modelId).stream(request)".
import { defineAgent, type ModelRequest, type ModelStreamPart } from '@lugos/core'
import { type Fetch, httpProvider } from '@lugos/provider-http'
import { describe, expect, it } from 'vitest'

const baseURL = 'https://inference.example.com/v1'
const delta = (text: string) =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`
const reply: Fetch = async () =>
  new Response(`${delta('Hello')}${delta(', world')}${delta('.')}data: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  })

const requestWith = (signal: AbortSignal): ModelRequest => ({
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Say hello.' }] }],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal,
})

describe('cancel a model call', () => {
  it('given a model call streaming, not yet started, waiting before a retry with the default sleep, or run by an agent, when the signal aborts, then the model call rejects with the reason at once, sends and yields nothing more, and the agent run ends with stop reason aborted', async () => {
    // Mid-stream: the abort after the first text delta ends the iteration.
    const streaming = new AbortController()
    const left = new Error('the user left')
    const model = httpProvider({ baseURL, fetch: reply }).chat('m')
    const parts: ModelStreamPart[] = []
    const reading = (async () => {
      for await (const part of model.stream(requestWith(streaming.signal))) {
        parts.push(part)
        streaming.abort(left)
      }
    })()
    await expect(reading).rejects.toBe(left)
    expect(parts).toEqual([{ type: 'text-delta', delta: 'Hello' }])

    // Before it starts: a signal already aborted sends nothing.
    let requests = 0
    const counting: Fetch = async (input, init) => {
      requests += 1
      return reply(input, init)
    }
    const late = new AbortController()
    late.abort('too late')
    const notStarted = (async () => {
      for await (const _ of httpProvider({ baseURL, fetch: counting })
        .chat('m')
        .stream(requestWith(late.signal))) {
        // nothing comes
      }
    })()
    await expect(notStarted).rejects.toBe('too late')
    expect(requests).toBe(0)

    // During the wait before a retry: Retry-After 30 s is a real timer that only the abort cuts.
    requests = 0
    const busyOnce: Fetch = async (input, init) => {
      requests += 1
      if (requests > 1) return reply(input, init)
      return new Response('busy', { status: 503, headers: { 'retry-after': '30' } })
    }
    const waiting = new AbortController()
    const deadline = new Error('deadline passed')
    setTimeout(() => waiting.abort(deadline), 0)
    const retrying = (async () => {
      for await (const _ of httpProvider({ baseURL, fetch: busyOnce })
        .chat('m')
        .stream(requestWith(waiting.signal))) {
        // aborted before any part
      }
    })()
    await expect(retrying).rejects.toBe(deadline)
    expect(requests).toBe(1)

    // A wait that ends (Retry-After 0) retries and streams the reply.
    requests = 0
    const busyBriefly: Fetch = async (input, init) =>
      ++requests > 1
        ? reply(input, init)
        : new Response('busy', { status: 503, headers: { 'retry-after': '0' } })
    const retried: ModelStreamPart[] = []
    for await (const part of httpProvider({ baseURL, fetch: busyBriefly })
      .chat('m')
      .stream(requestWith(new AbortController().signal))) {
      retried.push(part)
    }
    expect(requests).toBe(2)
    expect(retried.at(-1)).toMatchObject({ type: 'finish' })

    // Through an agent: the run's signal ends the run with stop reason aborted.
    const down: Fetch = async () =>
      new Response('busy', { status: 503, headers: { 'retry-after': '30' } })
    const agent = defineAgent({
      name: 'assistant',
      model: httpProvider({ baseURL, fetch: down }).chat('m'),
      budget: { maxSteps: 2 },
    })
    const run = new AbortController()
    setTimeout(() => run.abort(), 0)
    const result = await agent.run('Say hello.', { signal: run.signal }).result
    expect(result.stopReason).toBe('aborted')
  })
})
