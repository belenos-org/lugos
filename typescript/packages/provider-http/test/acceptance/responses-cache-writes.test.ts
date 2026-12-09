// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Open Responses cache writes: `usage.input_tokens_details.cache_write_tokens` of the terminal
// response becomes `cacheWriteInputTokens` (lugos-29d). Every recorded live-m7 count is 0, so the
// streams here are written by hand, with a count that no constant could give.
import type { ModelRequest, ModelStreamPart } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { httpProvider } from '../../src/index.ts'

/** An Open Responses stream of one text delta, then `response.completed` with `usage`. */
const streamWith = (usage: Record<string, unknown>) =>
  [
    {
      type: 'response.output_text.delta',
      item_id: 'msg_1',
      output_index: 0,
      content_index: 0,
      delta: 'Hello.',
      sequence_number: 0,
    },
    {
      type: 'response.completed',
      response: { id: 'resp_1', status: 'completed', output: [], usage },
      sequence_number: 1,
    },
  ]
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('')

/** The `responses('m')` model of a provider whose every request is answered with `body`. */
const answering = (body: string) =>
  httpProvider({
    baseURL: 'https://api.example.invalid/v1',
    apiKey: () => 'test-key',
    fetch: async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
  }).responses('m')

const request: ModelRequest = {
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Say hello.' }] }],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal: new AbortController().signal,
}

async function finishOf(body: string) {
  const parts: ModelStreamPart[] = []
  for await (const part of answering(body).stream(request)) parts.push(part)
  return parts.at(-1)
}

describe('Open Responses cache writes', () => {
  it('given an Open Responses stream whose terminal usage reports input_tokens_details { cached_tokens: 3, cache_write_tokens: 7 }, and one whose input_tokens_details has no cache_write_tokens, when each is streamed, then the first finish usage has cachedInputTokens 3 and cacheWriteInputTokens 7, and the second no cacheWriteInputTokens', async () => {
    const written = await finishOf(
      streamWith({
        input_tokens: 40,
        output_tokens: 5,
        total_tokens: 45,
        input_tokens_details: { cached_tokens: 3, cache_write_tokens: 7 },
        output_tokens_details: { reasoning_tokens: 2 },
      }),
    )
    expect(written).toEqual({
      type: 'finish',
      finishReason: { unified: 'stop', raw: 'completed' },
      usage: {
        inputTokens: 40,
        outputTokens: 5,
        cachedInputTokens: 3,
        cacheWriteInputTokens: 7,
        reasoningTokens: 2,
      },
    })
    const absent = await finishOf(
      streamWith({
        input_tokens: 40,
        output_tokens: 5,
        total_tokens: 45,
        input_tokens_details: { cached_tokens: 3 },
        output_tokens_details: { reasoning_tokens: 2 },
      }),
    )
    expect(absent).toEqual({
      type: 'finish',
      finishReason: { unified: 'stop', raw: 'completed' },
      usage: { inputTokens: 40, outputTokens: 5, cachedInputTokens: 3, reasoningTokens: 2 },
    })
    const usage = absent?.type === 'finish' ? absent.usage : undefined
    expect(usage).not.toHaveProperty('cacheWriteInputTokens')
  })
})
