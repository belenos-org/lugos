// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-MSG1 to FR-MSG7, FR-PD3's Messages half and FR-ID2's Messages case (ADR 0012, sections 1, 3
// and 4): the Messages model over hand-written cassettes in the Messages API wire format,
// version 2026-10-21 (test/support/write-messages-cassettes.ts), and over a recording fetch.
import { fileURLToPath } from 'node:url'
import type { ModelPort, ModelRequest, ModelStreamPart, Tool } from '@lugos/core'
import { defineAgent, LugosConfigError } from '@lugos/core'
import { fixedClock, recordReplay, sequentialIds } from '@lugos/testing'
import { modelPortContract, modelPortScenarios } from '@lugos/testing/contracts'
import { denyNetwork } from '@lugos/testing/deny-network'
import { describe, expect, it } from 'vitest'
import { httpProvider, ProviderError } from '../../src/index.ts'

const baseURL = 'https://api.example.invalid/v1'
const dirOf = (name: string) => fileURLToPath(new URL(`../cassettes/${name}`, import.meta.url))

type Sent = { readonly body: Record<string, unknown>; readonly headers: Headers }

/** A fetch over the cassettes in `test/cassettes/<name>` that also records what was sent. */
function cassettes(name: string) {
  const replay = recordReplay({ dir: dirOf(name), mode: 'replay' })
  const sent: Sent[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    sent.push({ body: JSON.parse(await request.clone().text()), headers: request.headers })
    return replay(request)
  }
  return { fetch, sent }
}

const STREAM = [
  'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":3}}}\n\n',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n',
  'event: message_stop\ndata: {"type":"message_stop"}\n\n',
].join('')

/** A fetch that answers every request with an empty Messages stream and keeps what was sent. */
function recording() {
  const sent: Sent[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    sent.push({ body: JSON.parse(await request.text()), headers: request.headers })
    return new Response(STREAM, { headers: { 'content-type': 'text/event-stream' } })
  }
  return { fetch, sent }
}

const provider = (fetch: ReturnType<typeof recording>['fetch'], headers = {}) =>
  httpProvider({ name: 'p', baseURL, apiKey: () => 'test-key', headers, fetch })

const hello = (): ModelRequest => ({
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Say hello.' }] }],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal: new AbortController().signal,
})

async function collect(model: ModelPort, request = hello()): Promise<ModelStreamPart[]> {
  const parts: ModelStreamPart[] = []
  for await (const part of model.stream(request)) parts.push(part)
  return parts
}

/** The `messages('m')` model over the cassettes in `test/cassettes/<name>`. */
function over(name: string) {
  const { fetch, sent } = cassettes(name)
  return { model: provider(fetch).messages('m', { maxTokens: 512 }), sent }
}

describe('httpProvider messages contract', () => {
  for (const { name, run } of modelPortContract((scenario) =>
    httpProvider({
      name: 'p',
      baseURL,
      apiKey: () => 'test-key',
      fetch: recordReplay({
        dir: dirOf(`messages-contract/${scenario.name.replaceAll(' ', '-')}`),
        mode: 'replay',
      }),
    }).messages('m', { maxTokens: 512 }),
  )) {
    it(
      `FR-MSG1: given messages('m', { maxTokens: 512 }) over Messages cassettes written for the contract scenarios, the tool-call one holding a thinking block before its tool_use, when the contract case "${name}" runs, then it passes`,
      run,
    )
  }

  it("FR-MSG1: the model's id is p:m, and the tool-call cassette yields its thinking block as provider data", async () => {
    const { model } = over('messages-contract/tool-call-reply')
    expect(model.id).toBe('p:m')
    const scenario = modelPortScenarios.find((each) => each.name === 'tool-call reply')
    if (scenario === undefined) throw new Error('no tool-call scenario')
    const parts = await collect(model, {
      ...scenario.request,
      signal: new AbortController().signal,
    })
    expect(parts.map((part) => part.type)).toEqual(['provider-data', 'tool-call', 'finish'])
    expect(parts[0]).toEqual({
      type: 'provider-data',
      source: 'messages/p',
      data: {
        item: { type: 'thinking', thinking: 'The user wants Paris.', signature: 'sig-0' },
        text: false,
        calls: 0,
      },
    })
  })
})

describe('FR-MSG2 the request body', () => {
  it("FR-MSG2: given two system messages, user text, an assistant tool call, tool results with one failure, a named tool choice, a JSON response format, maxOutputTokens 100, temperature 0.2 and seed 7, when the body is built, then system holds both texts in order, the results are tool_result blocks in a user message with is_error on the failure, tool_choice is { type: 'tool', name }, output_config.format holds the schema, max_tokens is 100, no temperature or seed, and anthropic-version 2026-10-21 and Bearer test-key are sent, the version even when the caller's headers set another", async () => {
    const { fetch, sent } = recording()
    const schema = { type: 'object', properties: { sky: { type: 'string' } } }
    const model = provider(fetch, { 'anthropic-version': '2020-01-01' }).messages('m', {
      maxTokens: 512,
    })
    await collect(model, {
      messages: [
        { role: 'system', content: 'First.' },
        { role: 'system', content: 'Second.' },
        { role: 'user', content: [{ type: 'text', text: 'Weather?' }] },
        {
          role: 'assistant',
          content: [
            { type: 'tool-call', callId: 'toolu_1', name: 'get_weather', input: 'not json' },
          ],
        },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              callId: 'toolu_1',
              name: 'get_weather',
              kind: 'value',
              output: 'sunny',
            },
            {
              type: 'tool-result',
              callId: 'toolu_2',
              name: 'get_time',
              kind: 'error',
              output: { code: 'tool_failed', message: 'down' },
            },
          ],
        },
      ],
      tools: [{ name: 'get_weather', description: 'Weather.', inputSchema: { type: 'object' } }],
      toolChoice: { type: 'tool', name: 'get_weather' },
      responseFormat: { type: 'json', schema },
      maxOutputTokens: 100,
      temperature: 0.2,
      seed: 7,
      signal: new AbortController().signal,
    })
    const [{ body, headers } = { body: {}, headers: new Headers() }] = sent
    expect(body).toEqual({
      model: 'm',
      system: [
        { type: 'text', text: 'First.' },
        { type: 'text', text: 'Second.' },
      ],
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Weather?' }] },
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: {} }],
        },
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'toolu_1', content: 'sunny' },
            {
              type: 'tool_result',
              tool_use_id: 'toolu_2',
              content: '{"code":"tool_failed","message":"down"}',
              is_error: true,
            },
          ],
        },
      ],
      tools: [{ name: 'get_weather', description: 'Weather.', input_schema: { type: 'object' } }],
      tool_choice: { type: 'tool', name: 'get_weather' },
      output_config: { format: { type: 'json_schema', schema } },
      max_tokens: 100,
      stream: true,
    })
    expect(headers.get('anthropic-version')).toBe('2026-10-21')
    expect(headers.get('authorization')).toBe('Bearer test-key')
  })
})

describe('FR-MSG3 maxTokens is required', () => {
  it("FR-MSG3: given messages('m', {}) and messages('m', { maxTokens: 0.5 }), when the model is built, then each throws LugosConfigError", () => {
    const p = provider(recording().fetch)
    // @ts-expect-error maxTokens is required.
    expect(() => p.messages('m', {})).toThrow(LugosConfigError)
    expect(() => p.messages('m', { maxTokens: 0.5 })).toThrow(LugosConfigError)
    expect(() => p.messages('m', { maxTokens: 0 })).toThrow(LugosConfigError)
  })
})

describe('FR-MSG4 thinking blocks across a tool loop', () => {
  it('FR-MSG4: given a reply with a thinking block, a text block, a redacted_thinking block, a tool_use whose partial_json comes in three deltas, a thinking block and a tool_use with no delta, when the stream is read and a second step runs, then it yields three provider-data parts, a text-delta per delta and two tool-call parts, the second with input {}, and the second request sends the blocks back in their order, each thinking block unchanged', async () => {
    const scoped = denyNetwork()
    try {
      const { fetch, sent } = cassettes('messages-blocks')
      const base = provider(fetch).messages('m', { maxTokens: 512 })
      const parts: ModelStreamPart[] = []
      const tool = (name: string, key: string, output: Record<string, string>): Tool => ({
        name,
        description:
          name === 'get_weather'
            ? 'The current weather in a city.'
            : 'The current time in a time zone.',
        inputSchema: { type: 'object', properties: { [key]: { type: 'string' } }, required: [key] },
        effect: 'read',
        execute: () => output,
      })
      const agent = defineAgent({
        name: 'weather',
        instructions: 'You report the weather.',
        model: {
          id: base.id,
          async *stream(request) {
            for await (const part of base.stream(request)) {
              parts.push(part)
              yield part
            }
          },
        },
        tools: [
          tool('get_weather', 'city', { sky: 'clear' }),
          tool('get_time', 'tz', { time: '12:00' }),
        ],
        budget: { maxSteps: 3 },
        clock: fixedClock(0),
        ids: sequentialIds(),
      })
      const result = await agent.run('Weather and time in Paris?').result
      expect(result).toMatchObject({ stopReason: 'end', output: 'Clear, 12:00.' })
      const firstReply = parts.slice(0, parts.findIndex((part) => part.type === 'finish') + 1)
      expect(firstReply.filter((part) => part.type === 'provider-data')).toHaveLength(3)
      expect(firstReply.filter((part) => part.type === 'text-delta')).toEqual([
        { type: 'text-delta', delta: 'Check' },
        { type: 'text-delta', delta: 'ing.' },
      ])
      expect(firstReply.filter((part) => part.type === 'tool-call')).toEqual([
        { type: 'tool-call', callId: 'toolu_1', name: 'get_weather', input: '{"city": "Paris"}' },
        { type: 'tool-call', callId: 'toolu_2', name: 'get_time', input: '{}' },
      ])
      // The cassette holds the second request exactly: it matched, so the order was kept.
      expect(sent).toHaveLength(2)
      expect(scoped.attempts).toEqual([])
    } finally {
      scoped.restore()
    }
  })
})

describe('FR-MSG5 stop reasons', () => {
  it('FR-MSG5: given cassettes ending with end_turn, stop_sequence, tool_use, max_tokens, model_context_window_exceeded, refusal and pause_turn, and one cut before message_stop, when each is read, then the finish reasons are stop, stop, tool-calls, length, length, content-filter, interrupted with raw pause_turn, and interrupted', async () => {
    const cases: readonly (readonly [string, object])[] = [
      ['end_turn', { unified: 'stop', raw: 'end_turn' }],
      ['stop_sequence', { unified: 'stop', raw: 'stop_sequence' }],
      ['tool_use', { unified: 'tool-calls', raw: 'tool_use' }],
      ['max_tokens', { unified: 'length', raw: 'max_tokens' }],
      [
        'model_context_window_exceeded',
        { unified: 'length', raw: 'model_context_window_exceeded' },
      ],
      ['refusal', { unified: 'content-filter', raw: 'refusal' }],
      ['pause_turn', { unified: 'interrupted', raw: 'pause_turn' }],
      ['cut', { unified: 'interrupted' }],
    ]
    for (const [name, finishReason] of cases) {
      const parts = await collect(over(`messages-stop/${name}`).model)
      expect(parts.at(-1)).toMatchObject({ type: 'finish', finishReason })
      expect((parts.at(-1) as { finishReason: unknown }).finishReason).toEqual(finishReason)
    }
  })
})

describe('FR-MSG6 usage', () => {
  it('FR-MSG6: given message_start with input 10, cache creation 20 and cache read 30 and two message_delta events with output 5 then 12, and a second cassette whose cache counts are null, when each is read, then usage is { inputTokens: 60, outputTokens: 12, cachedInputTokens: 30, cacheWriteInputTokens: 20 }, then inputTokens 10 with no cache key', async () => {
    const cached = await collect(over('messages-usage/cached').model)
    expect(cached.at(-1)).toMatchObject({
      usage: {
        inputTokens: 60,
        outputTokens: 12,
        cachedInputTokens: 30,
        cacheWriteInputTokens: 20,
      },
    })
    const nulls = await collect(over('messages-usage/null').model)
    expect(nulls.at(-1)).toMatchObject({ usage: { inputTokens: 10, outputTokens: 12 } })
    const nullFinish = nulls.at(-1)
    const nullUsage = nullFinish?.type === 'finish' ? nullFinish.usage : undefined
    expect(nullUsage).not.toHaveProperty('cachedInputTokens')
    expect(nullUsage).not.toHaveProperty('cacheWriteInputTokens')
  })
})

describe('FR-RES5 usage details on the Messages API', () => {
  it('FR-RES5: given the cassettes of FR-MSG6 and a Messages stream whose last message_delta carries output_tokens 19 and output_tokens_details { thinking_tokens: 7 }, when each stream is read, then usage is { inputTokens: 60, outputTokens: 12, cachedInputTokens: 30, cacheWriteInputTokens: 20 }, then inputTokens 10 with no cache key, then outputTokens 19 with reasoningTokens 7', async () => {
    const usageOf = (parts: readonly ModelStreamPart[]) => {
      const last = parts.at(-1)
      return last?.type === 'finish' ? last.usage : undefined
    }
    expect(usageOf(await collect(over('messages-usage/cached').model))).toEqual({
      inputTokens: 60,
      outputTokens: 12,
      cachedInputTokens: 30,
      cacheWriteInputTokens: 20,
    })
    expect(usageOf(await collect(over('messages-usage/null').model))).toEqual({
      inputTokens: 10,
      outputTokens: 12,
    })
    expect(usageOf(await collect(over('messages-usage/thinking').model))).toMatchObject({
      outputTokens: 19,
      reasoningTokens: 7,
    })
  })
})

describe('FR-MSG7 ignored events and errors', () => {
  it('FR-MSG7: given ping, a citations_delta, an unknown event type, then an error event, when the stream is read, then the unknown events give no part and the error event gives one error part, last', async () => {
    const parts = await collect(over('messages-noisy').model)
    expect(parts.map((part) => part.type)).toEqual(['text-delta', 'error'])
    const last = parts.at(-1)
    const error = last?.type === 'error' ? last.error : undefined
    expect(error).toBeInstanceOf(ProviderError)
    expect(error).toMatchObject({ providerCode: 'overloaded_error', message: 'Overloaded' })
  })
})

describe('FR-PD3 and FR-ID2, the Messages model', () => {
  it('FR-PD3: given an assistant message with provider data from open-responses/p, messages/p and other/p, then text and a tool call, when the Messages model of provider p builds its body, then it holds only the messages/p block, then the text and the tool call, and no well-formed block from messages/q or other/p', async () => {
    const { fetch, sent } = recording()
    const thinking = { type: 'thinking', thinking: 'Look it up.', signature: 'sig-9' }
    await collect(provider(fetch).messages('m', { maxTokens: 512 }), {
      ...hello(),
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Weather?' }] },
        {
          role: 'assistant',
          content: [
            {
              type: 'provider-data',
              source: 'open-responses/p',
              data: {
                item: { type: 'reasoning', summary: [], encrypted_content: 'enc-1' },
                text: false,
                calls: 0,
              },
            },
            {
              type: 'provider-data',
              source: 'messages/p',
              data: { item: thinking, text: false, calls: 0 },
            },
            { type: 'provider-data', source: 'other/p', data: { secret: 'x' } },
            // Well-formed thinking blocks from another endpoint and another format: only their
            // source keeps them out.
            {
              type: 'provider-data',
              source: 'messages/q',
              data: { item: { ...thinking, signature: 'sig-q' }, text: false, calls: 0 },
            },
            {
              type: 'provider-data',
              source: 'other/p',
              data: { item: { ...thinking, signature: 'sig-other' }, text: false, calls: 0 },
            },
            { type: 'text', text: 'Checking.' },
            {
              type: 'tool-call',
              callId: 'toolu_1',
              name: 'get_weather',
              input: '{"city":"Paris"}',
            },
          ],
        },
      ],
    })
    const messages = sent[0]?.body.messages as unknown[] | undefined
    expect(messages?.[1]).toEqual({
      role: 'assistant',
      content: [
        thinking,
        { type: 'text', text: 'Checking.' },
        { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'Paris' } },
      ],
    })
  })

  it('FR-ID2: given a Messages model whose body callback returns { top_k: 5 }, when it makes a model call, then it ends with one error part carrying a LugosConfigError naming top_k, requestSent false, and nothing is sent', async () => {
    const { fetch, sent } = recording()
    const parts = await collect(
      provider(fetch).messages('m', { maxTokens: 512, body: () => ({ top_k: 5 }) }),
    )
    expect(parts).toHaveLength(1)
    expect(parts[0]).toMatchObject({ type: 'error', requestSent: false })
    const error = parts[0]?.type === 'error' ? (parts[0].error as Error) : undefined
    expect(error).toBeInstanceOf(LugosConfigError)
    expect(error?.message).toMatch(/\btop_k\b/)
    expect(sent).toHaveLength(0)
    expect(() => provider(fetch).messages('m', { maxTokens: 512, body: { system: 'x' } })).toThrow(
      /\bsystem\b/,
    )
  })
})

describe('FR-MSG8 output_config through body', () => {
  it("FR-MSG8: given body { output_config: { effort: 'high' } }, a model call with a JSON response format and one without, a static body setting output_config.format, and a body callback returning it, when the model is built and called, then the first request's output_config holds the effort and lugos's format, the second only the effort, the static body throws LugosConfigError naming output_config.format, and the callback ends the model call with an error part carrying a LugosConfigError", async () => {
    const { fetch, sent } = recording()
    const schema = { type: 'object', properties: { sky: { type: 'string' } } }
    const model = provider(fetch).messages('m', {
      maxTokens: 512,
      body: { output_config: { effort: 'high' } },
    })
    await collect(model, { ...hello(), responseFormat: { type: 'json', schema } })
    await collect(model)
    expect(sent[0]?.body.output_config).toEqual({
      effort: 'high',
      format: { type: 'json_schema', schema },
    })
    expect(sent[1]?.body.output_config).toEqual({ effort: 'high' })

    const format = { output_config: { format: { type: 'json_schema', schema } } }
    expect(() => provider(fetch).messages('m', { maxTokens: 512, body: format })).toThrow(
      /output_config\.format/,
    )
    const late = provider(fetch).messages('m', { maxTokens: 512, body: () => format })
    const parts = await collect(late)
    expect(parts.at(-1)).toMatchObject({ type: 'error' })
    const error = (parts.at(-1) as { error: unknown }).error
    expect(error).toBeInstanceOf(LugosConfigError)
    expect((error as Error).message).toContain('output_config.format')
  })
})

describe('FR-MSG8 a non-object output_config', () => {
  it('FR-MSG8: given a static body whose output_config is null, a string or an array, and a body callback returning output_config null, when the model is built and called with a JSON response format, then each static body throws LugosConfigError naming output_config.format, and the callback ends the model call with an error part carrying one, nothing sent', async () => {
    const { fetch, sent } = recording()
    for (const value of [null, 'x', []]) {
      expect(() =>
        provider(fetch).messages('m', { maxTokens: 512, body: { output_config: value } }),
      ).toThrow(/output_config\.format/)
    }
    const schema = { type: 'object', properties: { sky: { type: 'string' } } }
    const late = provider(fetch).messages('m', {
      maxTokens: 512,
      body: () => ({ output_config: null }),
    })
    const parts = await collect(late, { ...hello(), responseFormat: { type: 'json', schema } })
    const error = (parts.at(-1) as { error?: unknown }).error
    expect(error).toBeInstanceOf(LugosConfigError)
    expect((error as Error).message).toContain('output_config.format')
    expect(sent).toEqual([])
  })
})
