// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// User task: know what a chat model call sends, to check an endpoint accepts it, or to stream a
// model yourself without an agent. A chat model is a `ModelPort`: `stream(request)` posts one
// streamed chat-completions request and yields the reply's parts. Reference: the package README,
// "Behaviour of chat(modelId).stream(request)".
import type { ModelRequest, ModelStreamPart } from '@lugos/core'
import { type Fetch, httpProvider, type MaxTokensField } from '@lugos/provider-http'
import { describe, expect, it } from 'vitest'

type Sent = { readonly [field: string]: unknown }

/** An endpoint that answers every request with "Done." and keeps each body it received. */
function recordingEndpoint() {
  const bodies: Sent[] = []
  const fetch: Fetch = async (input, init) => {
    bodies.push(await new Request(input, init).json())
    const events = [
      { choices: [{ index: 0, delta: { content: 'Done.' } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ]
    const text = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
    return new Response(`${text}data: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    })
  }
  return { fetch, bodies }
}

const question = (text: string): ModelRequest => ({
  messages: [{ role: 'user', content: [{ type: 'text', text }] }],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal: new AbortController().signal,
})

async function drain(stream: AsyncIterable<ModelStreamPart>): Promise<ModelStreamPart[]> {
  const parts: ModelStreamPart[] = []
  for await (const part of stream) parts.push(part)
  return parts
}

describe('send a conversation to a chat endpoint', () => {
  it('given a conversation with a system message, user text, an assistant tool call and tool results, when a chat model call streams it, then each message maps to its chat role, provider data is left out and the reply comes back as parts', async () => {
    const { fetch, bodies } = recordingEndpoint()
    const model = httpProvider({ baseURL: 'https://inference.example.com/v1', fetch }).chat('m')

    const parts = await drain(
      model.stream({
        ...question('unused'),
        messages: [
          { role: 'system', content: 'Be brief.' },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'a' },
              { type: 'text', text: 'b' },
            ],
          },
          {
            role: 'assistant',
            content: [
              // State another wire format returned: chat completions has no field for it.
              { type: 'provider-data', source: 'open-responses/openai-compatible', data: {} },
              { type: 'text', text: 'Checking.' },
              { type: 'tool-call', callId: 'c1', name: 'f', input: '{"x":1}' },
            ],
          },
          {
            role: 'tool',
            content: [
              { type: 'tool-result', callId: 'c1', name: 'f', kind: 'value', output: { y: 2 } },
              { type: 'tool-result', callId: 'c2', name: 'g', kind: 'error', output: 'boom' },
            ],
          },
          // A tool call whose input is not JSON is sent back as the model wrote it.
          {
            role: 'assistant',
            content: [{ type: 'tool-call', callId: 'c3', name: 'h', input: '{' }],
          },
        ],
      }),
    )

    expect(bodies[0]?.messages).toEqual([
      { role: 'system', content: 'Be brief.' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'a' },
          { type: 'text', text: 'b' },
        ],
      },
      {
        role: 'assistant',
        content: 'Checking.',
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'f', arguments: '{"x":1}' } }],
      },
      { role: 'tool', tool_call_id: 'c1', content: '{"y":2}' },
      { role: 'tool', tool_call_id: 'c2', content: 'boom' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'c3', type: 'function', function: { name: 'h', arguments: '{' } }],
      },
    ])
    expect(parts).toEqual([
      { type: 'text-delta', delta: 'Done.' },
      { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' } },
    ])
  })

  it('given a request with no option set, when it is sent, then the body streams, asks for usage and holds nothing else', async () => {
    const { fetch, bodies } = recordingEndpoint()
    const model = httpProvider({ baseURL: 'https://inference.example.com/v1', fetch }).chat('m')

    await drain(model.stream({ ...question('Hi'), messages: [] }))

    expect(bodies[0]).toEqual({
      model: 'm',
      messages: [],
      stream: true,
      stream_options: { include_usage: true },
    })
  })

  it('given tools and each tool choice, when a request is sent, then the tools go as functions and the choice as auto, none, required or a named function', async () => {
    const { fetch, bodies } = recordingEndpoint()
    const model = httpProvider({ baseURL: 'https://inference.example.com/v1', fetch }).chat('m')
    const tools = [{ name: 'f', description: 'd', inputSchema: { type: 'object' } }]

    for (const toolChoice of ['auto', 'none', 'required', { type: 'tool', name: 'f' }] as const) {
      await drain(model.stream({ ...question('Hi'), tools, toolChoice }))
    }

    expect(bodies.map((body) => body.tool_choice)).toEqual([
      'auto',
      'none',
      'required',
      { type: 'function', function: { name: 'f' } },
    ])
    expect(bodies[0]?.tools).toEqual([
      {
        type: 'function',
        function: { name: 'f', description: 'd', parameters: { type: 'object' } },
      },
    ])
  })

  it('given a JSON response format, an output token limit, a temperature and a seed, when a request is sent, then they go as response_format json_schema, the configured max tokens field, temperature and seed', async () => {
    const schema = { type: 'object', properties: { answer: { type: 'string' } } }
    const sent: Sent[] = []
    for (const maxTokensField of [undefined, 'max_completion_tokens'] as const) {
      const { fetch, bodies } = recordingEndpoint()
      // Some endpoints ignore max_tokens and honour only max_completion_tokens.
      const field: MaxTokensField | undefined = maxTokensField
      const provider = httpProvider({
        baseURL: 'https://inference.example.com/v1',
        fetch,
        ...(field === undefined ? {} : { maxTokensField: field }),
      })
      await drain(
        provider.chat('m').stream({
          ...question('Answer in JSON.'),
          responseFormat: { type: 'json', schema },
          maxOutputTokens: 64,
          temperature: 0,
          seed: 7,
        }),
      )
      sent.push(...bodies)
    }

    expect(sent[0]).toMatchObject({
      response_format: { type: 'json_schema', json_schema: { name: 'output', schema } },
      stream_options: { include_usage: true },
      max_tokens: 64,
      temperature: 0,
      seed: 7,
    })
    expect(sent[0]).not.toHaveProperty('max_completion_tokens')
    expect(sent[1]).toMatchObject({ max_completion_tokens: 64 })
    expect(sent[1]).not.toHaveProperty('max_tokens')
  })
})
