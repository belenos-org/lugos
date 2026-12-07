// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// User task: run an agent on a Messages API endpoint (`POST /messages`, version 2026-10-21),
// keeping the model's thinking blocks across a tool loop. `provider.messages(modelId,
// { maxTokens })` needs `maxTokens`: the API requires `max_tokens` and lugos has no default.
// Guide: docs/guides/provider-http.md, "The steps" (6); the package README, "Behaviour of
// messages(modelId, { maxTokens }).stream(request)".
import {
  defineAgent,
  LugosConfigError,
  type ModelRequest,
  type ModelStreamPart,
  type Tool,
} from '@lugos/core'
import { type Fetch, httpProvider, type MessagesOptions, ProviderError } from '@lugos/provider-http'
import { describe, expect, it } from 'vitest'

const baseURL = 'https://inference.example.com/v1'
const sse = (events: readonly unknown[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })
const start = (usage: object) => ({
  type: 'message_start',
  message: { id: 'msg_1', role: 'assistant', content: [], usage },
})
const block = (index: number, content_block: object, ...deltas: object[]) => [
  { type: 'content_block_start', index, content_block },
  ...deltas.map((delta) => ({ type: 'content_block_delta', index, delta })),
  { type: 'content_block_stop', index },
]
const stop = (stop_reason: string, output_tokens = 1) => [
  { type: 'message_delta', delta: { stop_reason }, usage: { output_tokens } },
  { type: 'message_stop' },
]

/** A Messages model whose endpoint streams `events`, keeping each body it is sent. */
function modelStreaming(events: readonly unknown[], options: MessagesOptions = { maxTokens: 512 }) {
  const bodies: { [field: string]: unknown }[] = []
  const fetch: Fetch = async (input, init) => {
    bodies.push(await new Request(input, init).json())
    return sse(events)
  }
  return { model: httpProvider({ name: 'p', baseURL, fetch }).messages('m', options), bodies }
}

const question = (text = 'Hi'): ModelRequest => ({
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

describe('connect a Messages endpoint', () => {
  it('given an agent with two tools, one failing, and a model that thinks before each tool call, when the agent runs, then the thinking blocks go back unchanged in their place, the failure goes back as is_error, and the usage counts cache reads', async () => {
    const sent: {
      version: string | null
      authorization: string | null
      body: { [field: string]: unknown }
    }[] = []
    const fetch: Fetch = async (input, init) => {
      const request = new Request(input, init)
      sent.push({
        version: request.headers.get('anthropic-version'),
        authorization: request.headers.get('authorization'),
        body: await request.json(),
      })
      if (sent.length === 1) {
        return sse([
          start({
            input_tokens: 10,
            cache_creation_input_tokens: 20,
            cache_read_input_tokens: 30,
            output_tokens: 1,
          }),
          ...block(
            0,
            { type: 'thinking', thinking: '' },
            { type: 'thinking_delta', thinking: 'Weather first.' },
            { type: 'signature_delta', signature: 'sig-1' },
          ),
          ...block(1, { type: 'text', text: '' }, { type: 'text_delta', text: 'Checking.' }),
          { type: 'ping' },
          ...block(
            2,
            { type: 'tool_use', id: 'toolu_1', name: 'weather', input: {} },
            { type: 'input_json_delta', partial_json: '{"city"' },
            { type: 'input_json_delta', partial_json: ': "Par' },
            { type: 'input_json_delta', partial_json: 'is"}' },
          ),
          ...block(3, { type: 'redacted_thinking', data: 'redacted-1' }),
          ...block(4, { type: 'tool_use', id: 'toolu_2', name: 'time', input: {} }),
          {
            type: 'message_delta',
            delta: { stop_reason: 'tool_use' },
            usage: { output_tokens: 5 },
          },
          ...stop('tool_use', 12),
        ])
      }
      return sse([
        start({
          input_tokens: 100,
          cache_creation_input_tokens: null,
          cache_read_input_tokens: null,
        }),
        ...block(0, { type: 'text', text: '' }, { type: 'text_delta', text: 'Clear.' }),
        ...stop('end_turn', 3),
      ])
    }
    const weather: Tool = {
      name: 'weather',
      description: 'The weather in a city.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => ({ sky: 'clear' }),
    }
    const time: Tool = {
      name: 'time',
      description: 'The time in a time zone.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => {
        throw new Error('clock unavailable')
      },
    }
    const provider = httpProvider({
      name: 'p',
      baseURL,
      apiKey: () => 'fake-key',
      // The version is the wire format: the adapter sets it after your headers.
      headers: { 'anthropic-version': '2023-06-01' },
      fetch,
    })
    const agent = defineAgent({
      name: 'weather',
      instructions: 'You report the weather.',
      model: provider.messages('m', { maxTokens: 512 }),
      tools: [weather, time],
      budget: { maxSteps: 3, maxOutputTokens: 400 },
    })

    const result = await agent.run('Weather and time in Paris?').result

    expect(result).toMatchObject({
      stopReason: 'end',
      output: 'Clear.',
      usage: { inputTokens: 160, outputTokens: 15 },
    })
    expect(sent.map(({ version, authorization }) => [version, authorization])).toEqual([
      ['2026-10-21', 'Bearer fake-key'],
      ['2026-10-21', 'Bearer fake-key'],
    ])
    expect(sent[0]?.body).toMatchObject({
      model: 'm',
      system: [{ type: 'text', text: 'You report the weather.' }],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Weather and time in Paris?' }] }],
      tools: [
        {
          name: 'weather',
          description: 'The weather in a city.',
          input_schema: { type: 'object' },
        },
        { name: 'time' },
      ],
      tool_choice: { type: 'auto' },
      max_tokens: 400, // the budget left, smaller than maxTokens
      stream: true,
    })
    expect(sent[0]?.body).not.toHaveProperty('temperature')
    expect(sent[1]?.body.messages).toMatchObject([
      { role: 'user' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Weather first.', signature: 'sig-1' },
          { type: 'text', text: 'Checking.' },
          { type: 'tool_use', id: 'toolu_1', name: 'weather', input: { city: 'Paris' } },
          { type: 'redacted_thinking', data: 'redacted-1' },
          { type: 'tool_use', id: 'toolu_2', name: 'time', input: {} },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: '{"sky":"clear"}' },
          { type: 'tool_result', tool_use_id: 'toolu_2', is_error: true },
        ],
      },
    ])
  })

  it('given two system messages, each tool choice and an output limit above maxTokens, when requests are sent, then the system texts join in order, required becomes any, a named tool becomes a tool choice, and max_tokens stays maxTokens', async () => {
    const { model, bodies } = modelStreaming(stop('end_turn'))
    const tools = [{ name: 'f', description: 'd', inputSchema: { type: 'object' } }]
    for (const toolChoice of ['auto', 'none', 'required', { type: 'tool', name: 'f' }] as const) {
      await drain(
        model.stream({
          ...question(),
          messages: [
            { role: 'system', content: 'One.' },
            { role: 'system', content: 'Two.' },
            ...question().messages,
          ],
          tools,
          toolChoice,
          maxOutputTokens: 1_000,
        }),
      )
    }

    expect(bodies[0]?.system).toEqual([
      { type: 'text', text: 'One.' },
      { type: 'text', text: 'Two.' },
    ])
    expect(bodies.map((body) => body.tool_choice)).toEqual([
      { type: 'auto' },
      { type: 'none' },
      { type: 'any' },
      { type: 'tool', name: 'f' },
    ])
    expect(bodies.map((body) => body.max_tokens)).toEqual([512, 512, 512, 512])
  })

  it('given a history whose tool call input is not a JSON object, and a reply whose tool_use block has no input delta, when the model call runs, then the history sends the input as {} and the reply yields the tool call with input {}', async () => {
    const { model, bodies } = modelStreaming([
      ...block(0, { type: 'tool_use', id: 'toolu_9', name: 'now', input: {} }),
      ...stop('tool_use'),
    ])

    const parts = await drain(
      model.stream({
        ...question(),
        messages: [
          ...question().messages,
          {
            role: 'assistant',
            content: [{ type: 'tool-call', callId: 'toolu_1', name: 'f', input: '[1]' }],
          },
          {
            role: 'tool',
            content: [
              { type: 'tool-result', callId: 'toolu_1', name: 'f', kind: 'value', output: 'ok' },
            ],
          },
        ],
      }),
    )

    expect(bodies[0]?.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
      {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_1', name: 'f', input: {} }],
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }] },
    ])
    expect(parts[0]).toEqual({ type: 'tool-call', callId: 'toolu_9', name: 'now', input: '{}' })
  })

  it('given each stop reason, when the reply is read, then finish holds the unified reason and the raw one; pause_turn and a stream cut before message_stop are interrupted', async () => {
    const cases = [
      ['end_turn', 'stop'],
      ['stop_sequence', 'stop'],
      ['tool_use', 'tool-calls'],
      ['max_tokens', 'length'],
      ['model_context_window_exceeded', 'length'],
      ['refusal', 'content-filter'],
      ['pause_turn', 'interrupted'],
      ['something_new', 'other'],
    ] as const
    for (const [raw, unified] of cases) {
      const parts = await drain(modelStreaming(stop(raw)).model.stream(question()))
      expect(parts.at(-1)).toMatchObject({ type: 'finish', finishReason: { unified, raw } })
    }
    const cut = await drain(
      modelStreaming([
        start({ input_tokens: 3 }),
        ...block(0, { type: 'text', text: '' }, { type: 'text_delta', text: 'Hel' }),
      ]).model.stream(question()),
    )
    expect(cut).toEqual([
      { type: 'text-delta', delta: 'Hel' },
      { type: 'finish', finishReason: { unified: 'interrupted' }, usage: { inputTokens: 3 } },
    ])
  })

  it('given a reply paused with pause_turn, when an agent runs, then the run ends with run.error model_incomplete instead of taking the paused reply as the answer', async () => {
    const { model } = modelStreaming([
      ...block(0, { type: 'text', text: '' }, { type: 'text_delta', text: 'Let me search' }),
      ...stop('pause_turn'),
    ])
    const agent = defineAgent({ name: 'assistant', model, budget: { maxSteps: 2 } })

    const result = await agent.run('Find it.').result

    expect(result.output).toBeUndefined()
    expect(result.error).toMatchObject({ code: 'model_incomplete' })
  })

  it('given ping, citations and unknown events then an error event, when the reply is read, then the unknown events give no part and the error ends the stream with one error part holding a ProviderError', async () => {
    const parts = await drain(
      modelStreaming([
        { type: 'ping' },
        ...block(
          0,
          { type: 'text', text: '' },
          { type: 'citations_delta', citation: {} },
          { type: 'text_delta', text: 'Hi' },
        ),
        { type: 'a_future_event' },
        { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
        ...stop('end_turn'),
      ]).model.stream(question()),
    )

    expect(parts).toHaveLength(2)
    expect(parts[0]).toEqual({ type: 'text-delta', delta: 'Hi' })
    const error = parts[1]?.type === 'error' ? parts[1].error : undefined
    expect(error).toBeInstanceOf(ProviderError)
    expect(error).toMatchObject({ providerCode: 'overloaded_error', message: 'Overloaded' })
  })

  it('given no maxTokens, or one that is not a positive integer, when the model is built, then it throws LugosConfigError', () => {
    const provider = httpProvider({ baseURL })
    // @ts-expect-error maxTokens is required.
    expect(() => provider.messages('m', {})).toThrow(LugosConfigError)
    for (const maxTokens of [0, 0.5, -1]) {
      expect(() => provider.messages('m', { maxTokens })).toThrow(LugosConfigError)
    }
  })
})
