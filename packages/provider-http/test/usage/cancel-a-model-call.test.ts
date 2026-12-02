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
  it('given a reply being streamed, when the signal aborts after the first text delta, then iteration rejects with the reason and yields nothing more', async () => {
    const controller = new AbortController()
    const reason = new Error('the user left')
    const model = httpProvider({ baseURL, fetch: reply }).chat('m')

    const parts: ModelStreamPart[] = []
    const reading = (async () => {
      for await (const part of model.stream(requestWith(controller.signal))) {
        parts.push(part)
        controller.abort(reason)
      }
    })()

    await expect(reading).rejects.toBe(reason)
    expect(parts).toEqual([{ type: 'text-delta', delta: 'Hello' }])
  })

  it('given a signal already aborted, when the model call starts, then it rejects with the reason and sends nothing', async () => {
    let requests = 0
    const counting: Fetch = async (input, init) => {
      requests += 1
      return reply(input, init)
    }
    const controller = new AbortController()
    controller.abort('too late')
    const model = httpProvider({ baseURL, fetch: counting }).chat('m')

    const reading = (async () => {
      for await (const _ of model.stream(requestWith(controller.signal))) {
        // nothing comes
      }
    })()

    await expect(reading).rejects.toBe('too late')
    expect(requests).toBe(0)
  })

  it('given a 503 and the default sleep, when the signal aborts during the wait before the retry, then the model call rejects with the reason and no retry is sent; a wait that ends retries', async () => {
    let requests = 0
    const busyOnce: Fetch = async (input, init) => {
      requests += 1
      if (requests > 1) return reply(input, init)
      // Retry-After 30 s: a real timer that only the abort can cut short.
      return new Response('busy', { status: 503, headers: { 'retry-after': '30' } })
    }
    const controller = new AbortController()
    const reason = new Error('deadline passed')
    const model = httpProvider({ baseURL, fetch: busyOnce }).chat('m')
    setTimeout(() => controller.abort(reason), 0)

    const reading = (async () => {
      for await (const _ of model.stream(requestWith(controller.signal))) {
        // aborted before any part
      }
    })()
    await expect(reading).rejects.toBe(reason)
    expect(requests).toBe(1)

    // Retry-After 0: the default sleep resolves at once and the retry streams the reply.
    requests = 0
    const busyBriefly: Fetch = async (input, init) =>
      ++requests > 1
        ? reply(input, init)
        : new Response('busy', { status: 503, headers: { 'retry-after': '0' } })
    const parts: ModelStreamPart[] = []
    const retried = httpProvider({ baseURL, fetch: busyBriefly }).chat('m')
    for await (const part of retried.stream(requestWith(new AbortController().signal))) {
      parts.push(part)
    }
    expect(requests).toBe(2)
    expect(parts.at(-1)).toMatchObject({ type: 'finish' })
  })

  it('given an agent whose endpoint keeps failing, when the run signal aborts during a retry wait, then the run ends with stop reason aborted', async () => {
    const down: Fetch = async () =>
      new Response('busy', { status: 503, headers: { 'retry-after': '30' } })
    const agent = defineAgent({
      name: 'assistant',
      model: httpProvider({ baseURL, fetch: down }).chat('m'),
      budget: { maxSteps: 2 },
    })
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 0)

    const result = await agent.run('Say hello.', { signal: controller.signal }).result

    expect(result.stopReason).toBe('aborted')
  })
})
