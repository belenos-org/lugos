// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// User task: use a provider's prompt cache. Cache hints are `body` fields: a top-level
// `cache_control: { type: 'ephemeral' }` on the Messages API (automatic caching), and a
// `prompt_cache_key` on chat completions and Open Responses (at most 64 characters there). A key
// per tenant goes in a per-run model built with its own `body`, which keeps the agent model's id.
// Cached reads come back as `cachedInputTokens`, a part of `inputTokens`. What breaks a cached
// prefix: anything that changes the system prompt, the tools or an earlier message, such as
// compaction or per-step tool selection. Compact in chunks and keep the tool list stable.
// Reference: the package README, "Cache hints".
import { defineAgent } from '@lugos/core'
import { type Fetch, httpProvider, type JsonObject } from '@lugos/provider-http'
import { describe, expect, it } from 'vitest'

const baseURL = 'https://inference.example.com/v1'
const sse = (events: readonly unknown[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })

/** An endpoint that keeps each body and answers with a reply whose prefix was cached. */
function endpoint() {
  const bodies: JsonObject[] = []
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    bodies.push(await request.json())
    if (request.url.endsWith('/messages')) {
      return sse([
        {
          type: 'message_start',
          message: { usage: { input_tokens: 4, cache_read_input_tokens: 900 } },
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Paris.' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
        { type: 'message_stop' },
      ])
    }
    return sse([
      { choices: [{ index: 0, delta: { content: 'Paris.' }, finish_reason: 'stop' }] },
      {
        choices: [],
        usage: {
          prompt_tokens: 904,
          completion_tokens: 3,
          prompt_tokens_details: { cached_tokens: 900 },
        },
      },
    ])
  }
  return { fetch, bodies }
}

describe('use a provider prompt cache', () => {
  it('given a Messages model with a top-level cache_control in body, when an agent runs, then the body holds the mark and the run usage counts the cached reads', async () => {
    const { fetch, bodies } = endpoint()
    const model = httpProvider({ baseURL, fetch }).messages('m', {
      maxTokens: 512,
      body: { cache_control: { type: 'ephemeral' } },
    })
    const agent = defineAgent({
      name: 'guide',
      instructions: 'You answer questions about the city guide below. …',
      model,
      budget: { maxSteps: 2 },
    })

    const result = await agent.run('What is the capital of France?').result

    expect(bodies[0]?.cache_control).toEqual({ type: 'ephemeral' })
    expect(result.usage).toEqual({ inputTokens: 904, outputTokens: 3, cachedInputTokens: 900 })
  })

  it('given a chat model, when each tenant runs with a per-run model whose body holds its prompt_cache_key, then each body holds its tenant key; a per-run model with another id is refused', async () => {
    const { fetch, bodies } = endpoint()
    const provider = httpProvider({ baseURL, fetch })
    const agent = defineAgent({ name: 'guide', model: provider.chat('m'), budget: { maxSteps: 2 } })

    for (const tenant of ['tenant-a', 'tenant-b']) {
      const model = provider.chat('m', { body: { prompt_cache_key: `guide-${tenant}` } })
      await agent.run('What is the capital of France?', { model }).result
    }

    expect(bodies.map((body) => body.prompt_cache_key)).toEqual([
      'guide-tenant-a',
      'guide-tenant-b',
    ])
    // The per-run model must keep the agent model's id: build it from the same model name.
    expect(() => agent.run('Hi', { model: provider.chat('other') })).toThrow(/same|id/)
  })
})
