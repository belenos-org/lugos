// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CTX25 (plan.md, M13; ADR 0016, section 12): provider cache hints are `body` fields. The
// recorded Messages session `live-m8/messages/cache` is replayed with the top-level
// `cache_control`; a chat cassette written by this test's fixture code and the generated Open
// Responses cassette `responses-prompt-cache-key` take `prompt_cache_key`. No source line of the
// provider changes for them: the behaviour exists, and these tests pin it.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ModelPort, ModelRequest, ModelStreamPart } from '@lugos/core'
import { type Cassette, recordReplay } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { httpProvider } from '../../src/index.ts'

/** A fetch over the cassettes in `dir` that also keeps each body it sent. */
function replaying(dir: string) {
  const replay = recordReplay({ dir, mode: 'replay' })
  const bodies: unknown[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    bodies.push(JSON.parse(await request.clone().text()))
    return replay(request)
  }
  return { fetch, bodies }
}

const cassettes = (name: string) => fileURLToPath(new URL(`../cassettes/${name}`, import.meta.url))

const ask = (system: string, text: string): ModelRequest => ({
  messages: [
    { role: 'system', content: system },
    { role: 'user', content: [{ type: 'text', text }] },
  ],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal: new AbortController().signal,
})

async function finishOf(model: ModelPort, request: ModelRequest) {
  const parts: ModelStreamPart[] = []
  for await (const part of model.stream(request)) parts.push(part)
  return parts.find((part) => part.type === 'finish')
}

/** The chat exchange, written by this fixture code: the request body and a streamed reply. */
function chatCassette(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lugos-cache-hints-'))
  const chunk = (fields: object) => `data: ${JSON.stringify({ id: 'chatcmpl-1', ...fields })}\n\n`
  const cassette: Cassette = {
    request: {
      method: 'POST',
      url: 'https://api.example.invalid/v1/chat/completions',
      headers: {},
      body: JSON.stringify({
        model: 'm',
        messages: [
          { role: 'system', content: 'You are terse.' },
          { role: 'user', content: 'Say hello.' },
        ],
        stream: true,
        stream_options: { include_usage: true },
        prompt_cache_key: 'tenant-42-support',
      }),
    },
    response: {
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' },
      body: [
        chunk({ choices: [{ index: 0, delta: { content: 'Hello.' }, finish_reason: null }] }),
        chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
        chunk({
          choices: [],
          usage: {
            prompt_tokens: 20,
            completion_tokens: 2,
            prompt_tokens_details: { cached_tokens: 16 },
          },
        }),
        'data: [DONE]\n\n',
      ].join(''),
    },
  }
  writeFileSync(join(dir, '001-post-v1-chat-completions.json'), JSON.stringify(cassette))
  return dir
}

describe('cache hints through body', () => {
  it("FR-CTX25: given the recorded session live-m8/messages/cache replayed with body: { cache_control: { type: 'ephemeral' } }, and chat and Open Responses cassettes with body: { prompt_cache_key }, when each model call is made, then the Messages request body holds the top-level cache_control and the finish usage has cachedInputTokens, and the chat and Open Responses bodies hold prompt_cache_key", async () => {
    // The Messages API: the recorded session sent the same long system prompt twice.
    const messages = replaying(cassettes('live-m8/messages/cache'))
    const model = httpProvider({
      baseURL: 'https://api.anthropic.com/v1',
      headers: () => ({ 'x-api-key': 'replayed' }),
      fetch: messages.fetch,
    }).messages('claude-opus-5-5', {
      maxTokens: 4096,
      body: { cache_control: { type: 'ephemeral' } },
    })
    // The recorded system prompt: about 6,000 tokens of stable prefix.
    const repeated = 'The reference text repeats so that the prefix can be cached. '.repeat(500)
    const system = `You are a terse assistant. Answer in one short sentence.\n${repeated}`
    const question = ask(system, 'What is the capital of France?')
    const finishes = [await finishOf(model, question), await finishOf(model, question)]
    expect(messages.bodies).toHaveLength(2)
    for (const body of messages.bodies) {
      expect(body).toMatchObject({ cache_control: { type: 'ephemeral' } })
    }
    for (const finish of finishes) {
      expect(finish?.type === 'finish' && finish.usage?.cachedInputTokens).toBe(9033)
    }

    // Chat completions and Open Responses: a prompt cache key.
    const body = { prompt_cache_key: 'tenant-42-support' }
    const chat = replaying(chatCassette())
    const responses = replaying(cassettes('responses-prompt-cache-key'))
    const baseURL = 'https://api.example.invalid/v1'
    const hello = ask('You are terse.', 'Say hello.')
    const chatFinish = await finishOf(
      httpProvider({ baseURL, fetch: chat.fetch }).chat('m', { body }),
      hello,
    )
    const responsesFinish = await finishOf(
      httpProvider({ baseURL, fetch: responses.fetch }).responses('m', { body }),
      hello,
    )
    expect(chat.bodies).toEqual([expect.objectContaining(body)])
    expect(responses.bodies).toEqual([expect.objectContaining(body)])
    expect(chatFinish?.type === 'finish' && chatFinish.usage?.cachedInputTokens).toBe(16)
    expect(responsesFinish?.type).toBe('finish')
  })
})
