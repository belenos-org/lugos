// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-OR1 and FR-OR3 to FR-OR11: the Open Responses model over hand-written cassettes in the
// Open Responses 2026-04-24 wire format (ADR 0011, sections 1 to 5).
import { fileURLToPath } from 'node:url'
import type { ModelRequest, ModelStreamPart, Tool } from '@lugos/core'
import { defineAgent, LugosConfigError } from '@lugos/core'
import { fixedClock, recordReplay, sequentialIds } from '@lugos/testing'
import { modelPortContract } from '@lugos/testing/contracts'
import { denyNetwork } from '@lugos/testing/deny-network'
import { describe, expect, it } from 'vitest'
import {
  type HttpProviderConfig,
  httpProvider,
  ProviderError,
  type ResponsesOptions,
} from '../../src/index.ts'

const baseURL = 'https://api.example.invalid/v1'

type Sent = {
  readonly method: string
  readonly url: string
  readonly body: Record<string, unknown>
  readonly headers: Headers
}

const dirOf = (name: string) => fileURLToPath(new URL(`../cassettes/${name}`, import.meta.url))

/** A fetch over the cassettes in `test/cassettes/<name>` that also records what was sent. */
function cassettes(name: string) {
  const replay = recordReplay({ dir: dirOf(name), mode: 'replay' })
  const sent: Sent[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    sent.push({
      method: request.method,
      url: request.url,
      body: JSON.parse(await request.clone().text()),
      headers: request.headers,
    })
    return replay(request)
  }
  return { fetch, sent }
}

/** A provider with a recording sleep; `overrides` replace any default. */
function setup(overrides: Partial<HttpProviderConfig> = {}) {
  const sleeps: number[] = []
  const provider = httpProvider({
    baseURL,
    apiKey: () => 'test-key',
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    random: () => 0.5,
    ...overrides,
  })
  return { provider, sleeps }
}

/** The `responses('m')` model over the cassettes in `test/cassettes/<name>`. */
function over(name: string, overrides: Partial<HttpProviderConfig> = {}) {
  const { fetch, sent } = cassettes(name)
  const { provider, sleeps } = setup({ fetch, ...overrides })
  return { model: provider.responses('m'), sent, sleeps }
}

const user = (text: string) => ({ role: 'user', content: [{ type: 'text', text }] }) as const

const textRequest = (signal = new AbortController().signal): ModelRequest => ({
  messages: [{ role: 'system', content: 'You are terse.' }, user('Say hello.')],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal,
})

const objectOf = (key: string) => ({
  type: 'object',
  properties: { [key]: { type: 'string' } },
  required: [key],
})
const tools = [
  {
    name: 'get_weather',
    description: 'The current weather in a city.',
    inputSchema: objectOf('city'),
  },
  {
    name: 'get_time',
    description: 'The current time in a time zone.',
    inputSchema: objectOf('tz'),
  },
]

const toolsRequest = (overrides: Partial<ModelRequest> = {}): ModelRequest => ({
  messages: [user('Weather and time in Paris?')],
  tools,
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal: new AbortController().signal,
  ...overrides,
})

async function collect(stream: AsyncIterable<ModelStreamPart>): Promise<ModelStreamPart[]> {
  const parts: ModelStreamPart[] = []
  for await (const part of stream) parts.push(part)
  return parts
}

const deltas = (...texts: string[]) =>
  texts.map((delta): ModelStreamPart => ({ type: 'text-delta', delta }))

const errorOf = (parts: readonly ModelStreamPart[]) => {
  const errors = parts.filter((part) => part.type === 'error')
  expect(errors).toHaveLength(1)
  expect(parts.at(-1)).toBe(errors[0])
  const error = errors[0]?.error
  expect(error).toBeInstanceOf(ProviderError)
  return error instanceof ProviderError ? error : undefined
}

/** FR-OR6's first cassette: text, then two tool calls in `output_index` order. */
const TWO_CALLS: readonly ModelStreamPart[] = [
  ...deltas('Let me ', 'check.'),
  { type: 'tool-call', callId: 'call_1', name: 'get_weather', input: '{"city":"Paris"}' },
  { type: 'tool-call', callId: 'call_2', name: 'get_time', input: '{"tz":"CET"}' },
  {
    type: 'finish',
    finishReason: { unified: 'tool-calls', raw: 'completed' },
    usage: { inputTokens: 80, outputTokens: 30, cachedInputTokens: 3, reasoningTokens: 2 },
  },
]

describe('httpProvider responses contract', () => {
  for (const { name, run } of modelPortContract((scenario) =>
    httpProvider({
      name: 'p',
      baseURL,
      apiKey: () => 'test-key',
      fetch: recordReplay({
        dir: dirOf(`responses-contract/${scenario.name.replaceAll(' ', '-')}`),
        mode: 'replay',
      }),
    }).responses('m'),
  )) {
    it(
      `FR-OR1: given responses('m') over Open Responses cassettes written for the contract scenarios, when the contract case "${name}" runs, then it passes`,
      run,
    )
  }

  it("FR-OR1: given httpProvider({ name: 'p', … }).responses('m'), when its id is read, then it is p:m", () => {
    expect(httpProvider({ name: 'p', baseURL }).responses('m').id).toBe('p:m')
  })
})

describe('httpProvider responses', () => {
  it('FR-OR3: given a ModelRequest with a system message, a user message, an assistant message with text and two tool calls, a tool message with a value, an error and a denied result, then a user message, when the model sends it, then the request is a stateless POST to /responses whose input holds the whole history in order, and an assistant message holding only tool calls gives no message item', async () => {
    const { model, sent } = over('responses-history')
    await collect(
      model.stream({
        ...textRequest(),
        messages: [
          { role: 'system', content: 'You are terse.' },
          user('Weather and time in Paris?'),
          {
            role: 'assistant',
            content: [
              { type: 'text', text: 'Checking.' },
              {
                type: 'tool-call',
                callId: 'call_1',
                name: 'get_weather',
                input: '{"city":"Paris"}',
              },
              { type: 'tool-call', callId: 'call_2', name: 'get_time', input: '{"tz":"CET"}' },
            ],
          },
          {
            role: 'tool',
            content: [
              {
                type: 'tool-result',
                callId: 'call_1',
                name: 'get_weather',
                kind: 'value',
                output: { sky: 'clear', temp: 18 },
              },
              {
                type: 'tool-result',
                callId: 'call_2',
                name: 'get_time',
                kind: 'error',
                output: { code: 'tool_failed', message: 'The clock is down.' },
              },
              {
                type: 'tool-result',
                callId: 'call_3',
                name: 'send',
                kind: 'denied',
                output: { code: 'denied', message: 'Not allowed.' },
              },
            ],
          },
          user('Thanks. And tomorrow?'),
        ],
      }),
    )
    await collect(
      model.stream({
        ...textRequest(),
        messages: [
          user('Weather?'),
          {
            role: 'assistant',
            content: [
              {
                type: 'tool-call',
                callId: 'call_4',
                name: 'get_weather',
                input: '{"city":"Paris"}',
              },
            ],
          },
          {
            role: 'tool',
            content: [
              {
                type: 'tool-result',
                callId: 'call_4',
                name: 'get_weather',
                kind: 'value',
                output: 'sunny',
              },
            ],
          },
        ],
      }),
    )

    expect(sent.map(({ method, url }) => [method, url])).toEqual([
      ['POST', `${baseURL}/responses`],
      ['POST', `${baseURL}/responses`],
    ])
    const [history, callsOnly] = sent.map(({ body }) => body)
    expect(history).toEqual({
      model: 'm',
      stream: true,
      store: false,
      input: [
        { type: 'message', role: 'system', content: 'You are terse.' },
        {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Weather and time in Paris?' }],
        },
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Checking.' }],
        },
        {
          type: 'function_call',
          call_id: 'call_1',
          name: 'get_weather',
          arguments: '{"city":"Paris"}',
        },
        { type: 'function_call', call_id: 'call_2', name: 'get_time', arguments: '{"tz":"CET"}' },
        { type: 'function_call_output', call_id: 'call_1', output: '{"sky":"clear","temp":18}' },
        {
          type: 'function_call_output',
          call_id: 'call_2',
          output: '{"code":"tool_failed","message":"The clock is down."}',
        },
        {
          type: 'function_call_output',
          call_id: 'call_3',
          output: '{"code":"denied","message":"Not allowed."}',
        },
        {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Thanks. And tomorrow?' }],
        },
      ],
    })
    for (const field of [
      'previous_response_id',
      'conversation',
      'include',
      'background',
      'instructions',
      'stream_options',
      'parallel_tool_calls',
    ]) {
      expect(history).not.toHaveProperty(field)
    }
    expect(callsOnly?.input).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Weather?' }] },
      {
        type: 'function_call',
        call_id: 'call_4',
        name: 'get_weather',
        arguments: '{"city":"Paris"}',
      },
      { type: 'function_call_output', call_id: 'call_4', output: 'sunny' },
    ])
  })

  it("FR-OR4: given requests with two tools and each toolChoice, no tool, a JSON responseFormat, maxOutputTokens 8 and temperature 0, seed 7, and a provider built with maxTokensField 'max_completion_tokens', when the model sends each, then tools are strict: false function tools, tool_choice is mapped, no tool gives no tools or tool_choice, the format is text.format json_schema, max_output_tokens is 8 unclamped with temperature 0 and no max_tokens or max_completion_tokens, and no body holds seed", async () => {
    const { fetch, sent } = cassettes('responses-options')
    const model = setup({ fetch }).provider.responses('m')
    const schema = objectOf('city')
    for (const toolChoice of [
      'auto',
      'none',
      'required',
      { type: 'tool', name: 'get_weather' },
    ] as const) {
      await collect(model.stream(toolsRequest({ toolChoice })))
    }
    await collect(model.stream(toolsRequest({ tools: [] })))
    await collect(
      model.stream(toolsRequest({ tools: [], responseFormat: { type: 'json', schema } })),
    )
    await collect(model.stream(toolsRequest({ tools: [], maxOutputTokens: 8, temperature: 0 })))
    await collect(model.stream(toolsRequest({ tools: [], seed: 7 })))
    const completion = setup({ fetch, maxTokensField: 'max_completion_tokens' }).provider
    await collect(
      completion
        .responses('m')
        .stream(toolsRequest({ tools: [], maxOutputTokens: 8, temperature: 0 })),
    )

    const bodies = sent.map(({ body }) => body)
    expect(bodies).toHaveLength(9)
    const functionTools = [
      {
        type: 'function',
        name: 'get_weather',
        description: 'The current weather in a city.',
        parameters: objectOf('city'),
        strict: false,
      },
      {
        type: 'function',
        name: 'get_time',
        description: 'The current time in a time zone.',
        parameters: objectOf('tz'),
        strict: false,
      },
    ]
    expect(bodies.slice(0, 4).map((body) => [body.tools, body.tool_choice])).toEqual([
      [functionTools, 'auto'],
      [functionTools, 'none'],
      [functionTools, 'required'],
      [functionTools, { type: 'function', name: 'get_weather' }],
    ])
    const [, , , , none, json, bounded, seeded, field] = bodies
    expect(none).not.toHaveProperty('tools')
    expect(none).not.toHaveProperty('tool_choice')
    expect(json?.text).toEqual({ format: { type: 'json_schema', name: 'output', schema } })
    for (const body of [bounded, field]) {
      expect(body).toHaveProperty('max_output_tokens', 8)
      expect(body).toHaveProperty('temperature', 0)
      expect(body).not.toHaveProperty('max_tokens')
      expect(body).not.toHaveProperty('max_completion_tokens')
    }
    expect(seeded).toEqual(none)
    for (const body of bodies) expect(body).not.toHaveProperty('seed')
  })

  it("FR-OR5: given cassettes streaming three output_text deltas then response.completed with usage, with and without a final [DONE], and a response.completed with usage: null, when they are streamed, then three text-deltas come out in order, then finish { unified: 'stop', raw: 'completed' } with usage exactly { inputTokens, outputTokens, cachedInputTokens, reasoningTokens }, the same without [DONE], and no usage without usage", async () => {
    const expected: ModelStreamPart[] = [
      ...deltas('Hello', ', ', 'world.'),
      {
        type: 'finish',
        finishReason: { unified: 'stop', raw: 'completed' },
        usage: { inputTokens: 12, outputTokens: 4, cachedInputTokens: 3, reasoningTokens: 2 },
      },
    ]
    for (const name of ['responses-text', 'responses-text-no-done']) {
      expect(await collect(over(name).model.stream(textRequest()))).toEqual(expected)
    }
    expect(await collect(over('responses-usage-null').model.stream(textRequest()))).toEqual([
      ...deltas('Hello', ', ', 'world.'),
      { type: 'finish', finishReason: { unified: 'stop', raw: 'completed' } },
    ])
  })

  it('FR-RES4: given the cassette responses-text, whose terminal usage reports input 12, output 4, cached 3 and reasoning 2, when it is streamed, then the finish usage is { inputTokens: 12, outputTokens: 4, cachedInputTokens: 3, reasoningTokens: 2 }', async () => {
    const parts = await collect(over('responses-text').model.stream(textRequest()))
    expect(parts.at(-1)).toEqual({
      type: 'finish',
      finishReason: { unified: 'stop', raw: 'completed' },
      usage: { inputTokens: 12, outputTokens: 4, cachedInputTokens: 3, reasoningTokens: 2 },
    })
  })

  it("FR-OR6: given two function_call items whose arguments arrive in deltas, a second function call item with no output_item.done before response.incomplete with reason max_output_tokens, and a function_call of the terminal output never streamed as an item, when they are streamed, then the tool-call parts come out in output_index order with the item's call_id, name and arguments byte for byte, the unfinished item is assembled from its added event and deltas, the terminal output's call follows the streamed ones, and finish follows the tool-call parts emitted", async () => {
    expect(await collect(over('responses-tool-calls').model.stream(toolsRequest()))).toEqual(
      TWO_CALLS,
    )
    expect(
      await collect(over('responses-tool-calls-incomplete').model.stream(toolsRequest())),
    ).toEqual([
      ...deltas('Let me ', 'check.'),
      { type: 'tool-call', callId: 'call_1', name: 'get_weather', input: '{"city":"Paris"}' },
      { type: 'tool-call', callId: 'call_2', name: 'get_time', input: '{"tz":"CE' },
      {
        type: 'finish',
        finishReason: { unified: 'length', raw: 'max_output_tokens' },
        usage: { inputTokens: 20, outputTokens: 16, cachedInputTokens: 3, reasoningTokens: 2 },
      },
    ])
    expect(
      await collect(over('responses-tool-calls-terminal-output').model.stream(toolsRequest())),
    ).toEqual([
      { type: 'tool-call', callId: 'call_1', name: 'get_weather', input: '{"city":"Paris"}' },
      { type: 'tool-call', callId: 'call_2', name: 'get_time', input: '{"tz":"CET"}' },
      {
        type: 'finish',
        finishReason: { unified: 'tool-calls', raw: 'completed' },
        usage: { inputTokens: 80, outputTokens: 20, cachedInputTokens: 3, reasoningTokens: 2 },
      },
    ])
  })

  it("FR-OR7: given cassettes ending with response.incomplete whose reason is content_filter and other_reason, a body that ends after deltas with no terminal event and a body with [DONE] and no terminal event, when they are streamed, then finish is content-filter and other with raw the reason, and both bodies without a terminal event give finish { unified: 'interrupted' }", async () => {
    const finishOf = async (name: string) =>
      (await collect(over(name).model.stream(textRequest()))).at(-1)
    const usage = { inputTokens: 20, outputTokens: 16, cachedInputTokens: 3, reasoningTokens: 2 }
    expect(await finishOf('responses-content-filter')).toEqual({
      type: 'finish',
      finishReason: { unified: 'content-filter', raw: 'content_filter' },
      usage,
    })
    expect(await finishOf('responses-other-reason')).toEqual({
      type: 'finish',
      finishReason: { unified: 'other', raw: 'other_reason' },
      usage,
    })
    for (const name of ['responses-eof', 'responses-done-no-terminal']) {
      expect(await collect(over(name).model.stream(textRequest()))).toEqual([
        ...deltas('Hello', ', wor'),
        { type: 'finish', finishReason: { unified: 'interrupted' } },
      ])
    }
  })

  it('FR-OR8: given an error event then response.failed, an error event whose code is null, response.failed alone, a data field that is not JSON, a 429 with Retry-After then a 200 with keys k1 then k2, and a 400 error envelope, when they are streamed, then each gives exactly one error part with nothing after it, a ProviderError with status 200, the provider code (or the type for a null code) and message, not retryable; the 429 is retried once after the injected sleep with Bearer k1 then Bearer k2 and completes; the 400 is not retried and gives one error part with requestSent', async () => {
    const streamed = await collect(over('responses-error-event').model.stream(textRequest()))
    expect(streamed.slice(0, -1)).toEqual(deltas('Hello', ', wor'))
    expect(errorOf(streamed)).toMatchObject({
      status: 200,
      providerCode: 'model_overloaded',
      message: 'The model is overloaded.',
      retryable: false,
    })
    const nullCode = await collect(over('responses-error-null-code').model.stream(textRequest()))
    expect(errorOf(nullCode)).toMatchObject({
      status: 200,
      providerCode: 'server_error',
      message: 'Something went wrong.',
      retryable: false,
    })
    const failed = await collect(over('responses-failed').model.stream(textRequest()))
    expect(errorOf(failed)).toMatchObject({
      status: 200,
      providerCode: 'model_error',
      message: 'The model failed.',
      retryable: false,
    })
    const invalid = await collect(over('responses-invalid-json').model.stream(textRequest()))
    expect(errorOf(invalid)).toMatchObject({ status: 200, retryable: false })

    const keys = ['k1', 'k2']
    const retried = over('responses-retry-429', { apiKey: () => keys.shift() ?? 'none' })
    const parts = await collect(retried.model.stream(textRequest()))
    expect(retried.sleeps).toEqual([2000])
    expect(retried.sent.map(({ headers }) => headers.get('authorization'))).toEqual([
      'Bearer k1',
      'Bearer k2',
    ])
    expect(parts.at(-1)).toMatchObject({
      type: 'finish',
      finishReason: { unified: 'stop', raw: 'completed' },
    })

    const refused = over('responses-error-400')
    const answer = await collect(refused.model.stream({ ...textRequest(), maxOutputTokens: 8 }))
    expect(refused.sent).toHaveLength(1)
    expect(refused.sleeps).toEqual([])
    expect(answer).toHaveLength(1)
    expect(answer[0]).toMatchObject({ type: 'error', requestSent: true })
    expect(errorOf(answer)).toMatchObject({
      status: 400,
      providerCode: 'invalid_value',
      message: 'max_output_tokens must be at least 16.',
      retryable: false,
    })
  })

  it("FR-OR9: given FR-OR6's first cassette interleaved with lifecycle, content part, text done, annotation, arguments done, reasoning, refusal and slug-prefixed events, when it is streamed, then the parts equal those of FR-OR6's first cassette and no part holds the refusal's or the reasoning's text", async () => {
    const parts = await collect(over('responses-noisy').model.stream(toolsRequest()))
    expect(parts).toEqual(TWO_CALLS)
    const text = JSON.stringify(parts)
    for (const dropped of ['I will not say that.', 'The user wants weather', 'Two lookups.']) {
      expect(text).not.toContain(dropped)
    }
  })

  it('FR-OR10: given an agent with the responses model over cassettes, one tool get_weather, a system instruction and a script of two model calls, when it runs, then it ends end with the second text, the second request holds the system item, the user message, the function_call item and its function_call_output in order with store: false, and denyNetwork records 0 attempts', async () => {
    const scoped = denyNetwork()
    try {
      const { fetch, sent } = cassettes('responses-agent')
      const getWeather: Tool = {
        name: 'get_weather',
        description: 'The current weather in a city.',
        inputSchema: objectOf('city'),
        effect: 'read',
        execute: () => ({ sky: 'clear', temp: 18 }),
      }
      const agent = defineAgent({
        name: 'weather',
        instructions: 'You report the weather.',
        model: setup({ fetch }).provider.responses('m'),
        tools: [getWeather],
        budget: { maxSteps: 3 },
        clock: fixedClock(0),
        ids: sequentialIds(),
      })
      const result = await agent.run('Weather in Paris?').result

      expect(result).toMatchObject({ stopReason: 'end', output: 'It is clear in Paris.' })
      expect(sent).toHaveLength(2)
      expect(sent[1]?.body).toMatchObject({ store: false })
      expect(sent[1]?.body.input).toEqual([
        { type: 'message', role: 'system', content: 'You report the weather.' },
        {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Weather in Paris?' }],
        },
        {
          type: 'function_call',
          call_id: 'call_1',
          name: 'get_weather',
          arguments: '{"city":"Paris"}',
        },
        { type: 'function_call_output', call_id: 'call_1', output: '{"sky":"clear","temp":18}' },
      ])
      expect(scoped.attempts).toEqual([])
    } finally {
      scoped.restore()
    }
  })

  it("FR-OR11: given a responses model whose iteration is broken by an abort after the first text-delta, responses(''), the provider built and responses('m', { apiKey }) called with a counting fetch, and a per-model apiKey with a provider header, when they are used, then the abort rejects with exactly signal.reason and no part follows, responses('') throws LugosConfigError, construction calls no fetch, and the request carries the per-model key and the provider's header", async () => {
    const { model } = over('responses-text')
    const controller = new AbortController()
    const reason = new Error('user left')
    const parts: ModelStreamPart[] = []
    const iterate = async () => {
      for await (const part of model.stream(textRequest(controller.signal))) {
        parts.push(part)
        controller.abort(reason)
      }
    }
    await expect(iterate()).rejects.toBe(reason)
    expect(parts).toEqual(deltas('Hello'))

    expect(() => setup().provider.responses('')).toThrow(LugosConfigError)

    const { fetch, sent } = cassettes('responses-text')
    let requests = 0
    const counting = (input: string | URL | Request, init?: RequestInit) => {
      requests++
      return fetch(input, init)
    }
    const { provider } = setup({ fetch: counting, headers: { 'x-tenant': 't1' } })
    const personal = provider.responses('m', { apiKey: () => 'mine' })
    expect(requests).toBe(0)
    await collect(personal.stream(textRequest()))
    expect(requests).toBe(1)
    expect(sent[0]?.headers.get('authorization')).toBe('Bearer mine')
    expect(sent[0]?.headers.get('x-tenant')).toBe('t1')
  })
})

const INCLUDE: ResponsesOptions = { body: { include: ['reasoning.encrypted_content'] } }

describe('FR-OR12 reasoning items as provider data', () => {
  /** Runs an agent over `name` with `body` include, and gives its model's parts and requests. */
  async function reasoningRun(name: string, options: ResponsesOptions = INCLUDE) {
    const { fetch, sent } = cassettes(name)
    const base = setup({ fetch, name: 'p' }).provider.responses('m', options)
    const parts: ModelStreamPart[] = []
    const agent = defineAgent({
      name: 'weather',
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
        {
          name: 'get_weather',
          description: 'The current weather in a city.',
          inputSchema: objectOf('city'),
          effect: 'read',
          execute: () => ({ sky: 'clear', temp: 18 }),
        },
      ],
      budget: { maxSteps: 3 },
      clock: fixedClock(0),
      ids: sequentialIds(),
    })
    const result = await agent.run('Weather in Paris?').result
    return { result, parts, sent }
  }

  it("FR-OR12: given a cassette whose output holds a reasoning item with id, summary, content and encrypted_content, then a function_call, and a second whose reasoning item has no encrypted_content, with body { include: ['reasoning.encrypted_content'] }, when two steps run on each, then the first yields one provider-data part from open-responses/p and its second request sends { type: 'reasoning', summary, encrypted_content } without id or content before the function_call item, its first request holding the include; the second yields no provider-data part and sends no reasoning item", async () => {
    const kept = await reasoningRun('responses-reasoning')
    expect(kept.result).toMatchObject({ stopReason: 'end', output: 'It is clear in Paris.' })
    const data = kept.parts.filter((part) => part.type === 'provider-data')
    expect(data).toHaveLength(1)
    expect(data[0]).toMatchObject({ type: 'provider-data', source: 'open-responses/p' })
    expect(kept.sent[0]?.body).toMatchObject({ include: ['reasoning.encrypted_content'] })
    expect(kept.sent[1]?.body.input).toEqual([
      {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Weather in Paris?' }],
      },
      {
        type: 'reasoning',
        summary: [{ type: 'summary_text', text: 'Look it up.' }],
        encrypted_content: 'enc-abc',
      },
      {
        type: 'function_call',
        call_id: 'call_1',
        name: 'get_weather',
        arguments: '{"city":"Paris"}',
      },
      { type: 'function_call_output', call_id: 'call_1', output: '{"sky":"clear","temp":18}' },
    ])

    const plain = await reasoningRun('responses-reasoning-plain')
    expect(plain.result).toMatchObject({ stopReason: 'end' })
    expect(plain.parts.filter((part) => part.type === 'provider-data')).toEqual([])
    expect(JSON.stringify(plain.sent[1]?.body.input)).not.toContain('reasoning')
  })

  it("FR-OR13: given a cassette whose reasoning item has raw reasoning_text content, no summary and no encrypted_content, then a function_call, when two steps run on a model with reasoningText: true, then one provider-data part comes out and the second request sends { type: 'reasoning', summary: [], content: [the reasoning_text] }, without id, before the function_call item; with reasoningText unset, no provider-data part comes out and no reasoning item is sent", async () => {
    const raw = await reasoningRun('responses-reasoning-text', { reasoningText: true })
    expect(raw.result).toMatchObject({ stopReason: 'end', output: 'It is clear in Paris.' })
    const data = raw.parts.filter((part) => part.type === 'provider-data')
    expect(data).toHaveLength(1)
    expect(raw.sent[0]?.body).not.toHaveProperty('include')
    expect(raw.sent[1]?.body.input).toEqual([
      {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Weather in Paris?' }],
      },
      {
        type: 'reasoning',
        summary: [],
        content: [{ type: 'reasoning_text', text: 'The user wants Paris; call get_weather.' }],
      },
      {
        type: 'function_call',
        call_id: 'call_1',
        name: 'get_weather',
        arguments: '{"city":"Paris"}',
      },
      { type: 'function_call_output', call_id: 'call_1', output: '{"sky":"clear","temp":18}' },
    ])

    const off = setup({ fetch: cassettes('responses-reasoning-text').fetch, name: 'p' })
    const parts: ModelStreamPart[] = []
    for await (const part of off.provider.responses('m').stream({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Weather in Paris?' }] }],
      tools: [
        {
          name: 'get_weather',
          description: 'The current weather in a city.',
          inputSchema: objectOf('city'),
        },
      ],
      toolChoice: 'auto',
      responseFormat: { type: 'text' },
      signal: new AbortController().signal,
    }))
      parts.push(part)
    expect(parts.filter((part) => part.type === 'provider-data')).toEqual([])
  })

  it('FR-OR13: given reasoningText that is not a boolean, when the model is built, then LugosConfigError is thrown', () => {
    const { provider } = setup({ fetch: cassettes('responses-reasoning-text').fetch, name: 'p' })
    const wrong = { reasoningText: 'yes' } as unknown as ResponsesOptions
    expect(() => provider.responses('m', wrong)).toThrow(LugosConfigError)
  })
})
