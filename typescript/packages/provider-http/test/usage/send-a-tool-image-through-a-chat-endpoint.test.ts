// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// User task: use a tool that returns an image (tool content) with a chat-completions endpoint.
// A chat `tool` message holds text only, so the adapter refuses the model call that would carry
// the image, before sending it: a ProviderError coded `mapping_unsupported`, not retryable and not
// charged. The tool has already run. The remedy is a `prepareModel` middleware that sends each
// tool content's JSON output alone; the Responses and Messages formats carry the image as it is.
//
// The endpoint is an in-memory server passed as `fetch`, so the program runs offline.
import { type AgentEvent, defineAgent, type Middleware, type Tool, toolContent } from '@lugos/core'
import { type Fetch, httpProvider, ProviderError } from '@lugos/provider-http'
import { describe, expect, it } from 'vitest'

const chunk = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`
const stream = (events: readonly string[]) =>
  new Response([...events, 'data: [DONE]\n\n'].join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })

/** A chat endpoint that asks for the chart first, then answers; it keeps each body it receives. */
function chatEndpoint() {
  const bodies: { readonly messages: readonly { readonly role: string }[] }[] = []
  const fetch: Fetch = async (input, init) => {
    const body = await new Request(input, init).json()
    bodies.push(body)
    const done = { choices: [], usage: { prompt_tokens: 40, completion_tokens: 5 } }
    if (bodies.length > 1) {
      return stream([
        chunk({ choices: [{ index: 0, delta: { content: 'Sales peak in June.' } }] }),
        chunk(done),
      ])
    }
    const call = {
      index: 0,
      id: 'call_1',
      type: 'function',
      function: { name: 'plot_sales', arguments: '{}' },
    }
    return stream([
      chunk({
        choices: [{ index: 0, delta: { tool_calls: [call] }, finish_reason: 'tool_calls' }],
      }),
      chunk(done),
    ])
  }
  return { fetch, bodies }
}

// A real 1×1 PNG, base64-encoded.
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const plotSales: Tool = {
  name: 'plot_sales',
  description: 'Plot the monthly sales as a chart.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () =>
    toolContent([{ type: 'image', mediaType: 'image/png', data: PIXEL }], { peak: 'June' }),
}

/** The remedy: each tool content result goes to the model as its JSON output alone. */
const outputOnly: Middleware = {
  prepareModel: (_ctx, request) => ({
    tools: request.tools,
    messages: request.messages.map((message) =>
      message.role !== 'tool'
        ? message
        : {
            role: 'tool',
            content: message.content.map(({ content: _image, ...result }) =>
              result.kind === 'content' ? { ...result, kind: 'value' } : result,
            ),
          },
    ),
  }),
}

async function run(middleware: readonly Middleware[]) {
  const endpoint = chatEndpoint()
  const provider = httpProvider({
    baseURL: 'https://inference.example.com/v1',
    apiKey: () => 'fake-key',
    fetch: endpoint.fetch,
  })
  const analyst = defineAgent({
    name: 'analyst',
    model: provider.chat('vision-model'),
    tools: [plotSales],
    middleware,
    budget: { maxSteps: 2 },
  })
  const events: AgentEvent[] = []
  for await (const event of analyst.run('How did sales go?')) events.push(event)
  return { events, bodies: endpoint.bodies }
}

describe('send a tool image through a chat endpoint', () => {
  it('given a tool that returns an image and a chat endpoint, when the agent runs, then the second model call is refused before it is sent with mapping_unsupported; with a middleware that sends the tool output alone, the run answers', async () => {
    const refused = await run([])
    expect(refused.bodies).toHaveLength(1)
    expect(refused.events.at(-1)).toMatchObject({
      type: 'run.error',
      error: { name: 'ProviderError', code: 'mapping_unsupported' },
    })
    // Only the first model call was sent, so only its usage was charged.
    expect(refused.events.filter((event) => event.type === 'usage')).toHaveLength(1)
    // The code a model port yields for it, before any request.
    const error = new ProviderError({ code: 'mapping_unsupported', status: 0, message: 'refused' })
    expect(error.retryable).toBe(false)

    const remedied = await run([outputOnly])
    expect(remedied.bodies).toHaveLength(2)
    expect(remedied.bodies[1]?.messages.at(-1)).toEqual({
      role: 'tool',
      tool_call_id: 'call_1',
      content: '{"peak":"June"}',
    })
    expect(remedied.events.at(-1)).toEqual({
      type: 'run.finished',
      stopReason: 'end',
      output: 'Sales peak in June.',
    })
  })
})
