// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// User task: run an agent on an Open Responses endpoint (`POST /responses`), keeping the model's
// reasoning across a tool loop. `provider.responses(modelId)` is stateless: each model call sends
// the whole history with `store: false`. A reasoning item comes back as provider data and is sent
// at the next model call, in its place. Guide: docs/guides/provider-http.md, "The steps" (6); the
// package README, "Behaviour of responses(modelId).stream(request)".
import {
  defineAgent,
  type ModelRequest,
  type ModelStreamPart,
  type ProviderDataPart,
  type Tool,
} from '@lugos/core'
import {
  type Fetch,
  httpProvider,
  ProviderError,
  type ResponsesOptions,
} from '@lugos/provider-http'
import { describe, expect, it } from 'vitest'

const baseURL = 'https://inference.example.com/v1'
const sse = (events: readonly unknown[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })
const added = (index: number, item: object) => ({
  type: 'response.output_item.added',
  output_index: index,
  item,
})
const done = (index: number, item: object) => ({
  type: 'response.output_item.done',
  output_index: index,
  item,
})
const argumentsDelta = (index: number, delta: string) => ({
  type: 'response.function_call_arguments.delta',
  item_id: '',
  output_index: index,
  delta,
})
const call = (callId: string, name: string, args = '') => ({
  type: 'function_call',
  id: '',
  call_id: callId,
  name,
  arguments: args,
})
const completed = (usage?: object, output: readonly object[] = []) => ({
  type: 'response.completed',
  response: { status: 'completed', output, ...(usage && { usage }) },
})

/** A responses model whose endpoint streams `events`, keeping each body it is sent. */
function modelStreaming(events: readonly unknown[], options: ResponsesOptions = {}) {
  const bodies: { input: unknown[] }[] = []
  const fetch: Fetch = async (input, init) => {
    bodies.push(await new Request(input, init).json())
    return sse(events)
  }
  return { model: httpProvider({ name: 'p', baseURL, fetch }).responses('m', options), bodies }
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

describe('connect an Open Responses endpoint', () => {
  it('given an agent with two tools and a server that reasons between two function calls, when the agent runs, then the reasoning item goes back in its place without its id, the tool results go as function_call_output items, and every request is stateless', async () => {
    const reasoning = {
      type: 'reasoning',
      id: 'rs_1',
      summary: [{ type: 'summary_text', text: 'Then the time.' }],
      content: [{ type: 'reasoning_text', text: 'Raw thoughts.' }],
      encrypted_content: 'enc-1',
    }
    const bodies: { [field: string]: unknown }[] = []
    const fetch: Fetch = async (input, init) => {
      bodies.push(await new Request(input, init).json())
      if (bodies.length === 1) {
        return sse([
          added(0, call('c1', 'weather')),
          argumentsDelta(0, '{"city":'),
          argumentsDelta(0, '"Paris"}'),
          done(1, reasoning),
          done(2, call('c2', 'time', '{"tz":"CET"}')),
          completed({ input_tokens: 40, output_tokens: 30 }),
        ])
      }
      return sse([
        added(0, { type: 'message', id: 'msg_1', role: 'assistant', content: [] }),
        { type: 'response.output_text.delta', output_index: 0, delta: 'Clear, ' },
        { type: 'response.output_text.delta', output_index: 0, delta: '12:00.' },
        completed({ input_tokens: 70, output_tokens: 6 }),
      ])
    }
    const tool = (name: string, output: object): Tool => ({
      name,
      description: `The ${name} in a place.`,
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => output,
    })
    const provider = httpProvider({
      name: 'p',
      baseURL,
      fetch,
      // Servers send encrypted reasoning only when asked.
      body: { include: ['reasoning.encrypted_content'] },
    })
    const agent = defineAgent({
      name: 'weather',
      instructions: 'You report the weather.',
      model: provider.responses('m'),
      tools: [tool('weather', { sky: 'clear' }), tool('time', { time: '12:00' })],
      budget: { maxSteps: 3 },
    })

    const result = await agent.run('Weather and time in Paris?').result

    expect(result).toMatchObject({
      stopReason: 'end',
      output: 'Clear, 12:00.',
      usage: { inputTokens: 110, outputTokens: 36 },
    })
    expect(bodies[0]).toEqual({
      model: 'm',
      input: [
        { type: 'message', role: 'system', content: 'You report the weather.' },
        {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Weather and time in Paris?' }],
        },
      ],
      tools: [
        {
          type: 'function',
          name: 'weather',
          description: 'The weather in a place.',
          parameters: { type: 'object' },
          strict: false,
        },
        {
          type: 'function',
          name: 'time',
          description: 'The time in a place.',
          parameters: { type: 'object' },
          strict: false,
        },
      ],
      tool_choice: 'auto',
      include: ['reasoning.encrypted_content'],
      stream: true,
      store: false,
    })
    expect(bodies[1]?.input).toEqual([
      { type: 'message', role: 'system', content: 'You report the weather.' },
      {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Weather and time in Paris?' }],
      },
      { type: 'function_call', call_id: 'c1', name: 'weather', arguments: '{"city":"Paris"}' },
      { type: 'reasoning', summary: reasoning.summary, encrypted_content: 'enc-1' },
      { type: 'function_call', call_id: 'c2', name: 'time', arguments: '{"tz":"CET"}' },
      { type: 'function_call_output', call_id: 'c1', output: '{"sky":"clear"}' },
      { type: 'function_call_output', call_id: 'c2', output: '{"time":"12:00"}' },
    ])
  })

  it('given a JSON response format, a named tool choice, an output token limit, a temperature and a seed, when a request is sent, then they map to text.format, a named function, max_output_tokens and temperature, and the seed is not sent', async () => {
    const { model, bodies } = modelStreaming([completed()])
    const schema = { type: 'object' }

    await drain(
      model.stream({
        ...question(),
        tools: [{ name: 'f', description: 'd', inputSchema: schema }],
        toolChoice: { type: 'tool', name: 'f' },
        responseFormat: { type: 'json', schema },
        maxOutputTokens: 8,
        temperature: 0,
        seed: 7,
      }),
    )

    expect(bodies[0]).toMatchObject({
      tool_choice: { type: 'function', name: 'f' },
      text: { format: { type: 'json_schema', name: 'output', schema } },
      max_output_tokens: 8,
      temperature: 0,
    })
    expect(bodies[0]).not.toHaveProperty('seed')
  })

  it('given a single tool call and each terminal event, when the reply is read, then completed with a tool call finishes tool-calls, incomplete gives length, content-filter or other, and a stream with no terminal event finishes interrupted after the tool call it streamed', async () => {
    const finishOf = async (events: readonly unknown[]) =>
      (await drain(modelStreaming(events).model.stream(question()))).at(-1)
    const oneCall = [added(0, call('c1', 'f', '{}'))]
    const incomplete = (reason: string) => ({
      type: 'response.incomplete',
      response: { status: 'incomplete', incomplete_details: { reason }, output: [] },
    })

    expect(await finishOf([...oneCall, completed({ input_tokens: 5, output_tokens: 2 })])).toEqual({
      type: 'finish',
      finishReason: { unified: 'tool-calls', raw: 'completed' },
      usage: { inputTokens: 5, outputTokens: 2 },
    })
    expect(await finishOf([completed()])).toEqual({
      type: 'finish',
      finishReason: { unified: 'stop', raw: 'completed' },
    })
    expect(await finishOf([incomplete('max_output_tokens')])).toMatchObject({
      finishReason: { unified: 'length' },
    })
    expect(await finishOf([incomplete('content_filter')])).toMatchObject({
      finishReason: { unified: 'content-filter' },
    })
    expect(await finishOf([incomplete('something_new')])).toMatchObject({
      finishReason: { unified: 'other' },
    })
    expect(await drain(modelStreaming(oneCall).model.stream(question()))).toEqual([
      { type: 'tool-call', callId: 'c1', name: 'f', input: '{}' },
      { type: 'finish', finishReason: { unified: 'interrupted' } },
    ])
  })

  // Regression test of the M7 judge's findings F1 and F2 (empty item ids, a done item without
  // arguments): keep it when rationalising (G-2).
  it('given function calls with empty item ids, out of order, a finished item without arguments and a function call found only in the terminal output, when the reply is read, then each tool call keeps its own arguments and they come out in output order, the late one last', async () => {
    const { model } = modelStreaming([
      added(2, call('c3', 'h', '{"c":3}')),
      added(0, call('c1', 'f')),
      argumentsDelta(0, '{"a":1}'),
      added(1, call('c2', 'g')),
      argumentsDelta(1, '{"b":2}'),
      // The finished item of c1 carries no arguments: the streamed ones stay.
      done(0, { type: 'function_call', id: '', call_id: 'c1', name: 'f' }),
      completed(undefined, [call('c1', 'f', '{"a":1}'), call('c4', 'k', '{"d":4}')]),
    ])

    const parts = await drain(model.stream(question()))

    expect(parts.filter((part) => part.type === 'tool-call')).toEqual([
      { type: 'tool-call', callId: 'c1', name: 'f', input: '{"a":1}' },
      { type: 'tool-call', callId: 'c2', name: 'g', input: '{"b":2}' },
      { type: 'tool-call', callId: 'c3', name: 'h', input: '{"c":3}' },
      { type: 'tool-call', callId: 'c4', name: 'k', input: '{"d":4}' },
    ])
  })

  it('given a reasoning item with raw text and no encrypted_content, when the model runs without and then with reasoningText, then the first drops it entirely and the second keeps the text and sends it back as the item content', async () => {
    const thought = {
      type: 'reasoning',
      id: 'rs_1',
      summary: [],
      content: [{ type: 'reasoning_text', text: 'The user wants Paris.' }],
    }
    const events = [done(0, thought), done(1, call('c1', 'f', '{}')), completed()]

    const plain = await drain(modelStreaming(events).model.stream(question()))
    expect(plain.filter((part) => part.type === 'provider-data')).toEqual([])

    const raw = modelStreaming(events, { reasoningText: true })
    const parts = await drain(raw.model.stream(question()))
    const kept = parts.filter((part): part is ProviderDataPart => part.type === 'provider-data')
    expect(kept).toMatchObject([{ source: 'open-responses/p' }])
    await drain(
      raw.model.stream({
        ...question(),
        messages: [
          ...question().messages,
          {
            role: 'assistant',
            content: [...kept, { type: 'tool-call', callId: 'c1', name: 'f', input: '{}' }],
          },
        ],
      }),
    )
    expect(raw.bodies[1]?.input[1]).toEqual({
      type: 'reasoning',
      summary: [],
      content: [{ type: 'reasoning_text', text: 'The user wants Paris.' }],
    })
  })

  it('given provider data from another provider or another wire format, when this provider builds its next request, then only its own reasoning items go back', async () => {
    const item = (source: string, encrypted: string) => ({
      type: 'provider-data' as const,
      source,
      data: {
        item: { type: 'reasoning', summary: [], encrypted_content: encrypted },
        text: false,
        calls: 0,
      },
    })
    const { model, bodies } = modelStreaming([completed()])

    await drain(
      model.stream({
        ...question(),
        messages: [
          ...question().messages,
          {
            role: 'assistant',
            content: [
              item('open-responses/p', 'mine'),
              item('open-responses/other', 'theirs'),
              item('messages/p', 'another-format'),
              { type: 'text', text: 'Hello.' },
            ],
          },
        ],
      }),
    )

    expect(bodies[0]?.input.slice(1)).toEqual([
      { type: 'reasoning', summary: [], encrypted_content: 'mine' },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello.' }] },
    ])
  })

  it('given an error event, a failed response and a route the server does not serve, when the reply is read, then each ends the stream with one error part holding a ProviderError, and no finish part', async () => {
    const errorEvent = {
      type: 'error',
      error: {
        type: 'server_error',
        code: 'model_overloaded',
        message: 'The model is overloaded.',
      },
    }
    const failed = {
      type: 'response.failed',
      response: { status: 'failed', error: { code: 'rate_limit_exceeded', message: 'Slow down.' } },
    }
    for (const events of [[errorEvent, failed], [failed]]) {
      const parts = await drain(modelStreaming(events).model.stream(question()))
      expect(parts).toHaveLength(1)
      expect(parts[0]?.type === 'error' && parts[0].error).toBeInstanceOf(ProviderError)
    }
    const [first] = await drain(modelStreaming([errorEvent, failed]).model.stream(question()))
    expect(first).toMatchObject({
      error: { providerCode: 'model_overloaded', message: 'The model is overloaded.' },
    })

    const unserved: Fetch = async () =>
      Response.json(
        { error: { message: 'route not supported for this model', type: 'route_not_supported' } },
        { status: 422 },
      )
    const [part] = await drain(
      httpProvider({ baseURL, fetch: unserved }).responses('chat-model').stream(question()),
    )
    expect(part).toMatchObject({
      type: 'error',
      error: { status: 422, providerCode: 'route_not_supported', retryable: false },
    })
  })
})
