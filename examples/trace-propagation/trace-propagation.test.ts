// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-GOV25 to FR-GOV27 (plan.md, M14; ADR 0017, section 9): W3C trace context on the caller's
// own requests, through a per-run carrier that the traced agent fills. Each run carries its
// carrier in its context; the run's model (provider-http, over cassettes this file writes before
// the first model call), its remote agent (A2A) and its MCP server read it at each request. The
// propagator is the application's: here a hand-written W3C Trace Context one, as the M14 tests
// use no new dependency. No request leaves the process: every `fetch` is a function of this file.
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type A2aConnection, connectA2a } from '@lugos/a2a'
import { defineAgent, type JsonValue, type Tool, type ToolResult } from '@lugos/core'
import { connectMcp } from '@lugos/mcp'
import { type TraceCarrier, traceCarrier, tracedAgent } from '@lugos/otel'
import { httpProvider } from '@lugos/provider-http'
import { type Cassette, fakeModel, recordReplay } from '@lugos/testing'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { isSpanContextValid, type TextMapPropagator, trace } from '@opentelemetry/api'
import {
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace'
import { afterAll, describe, expect, it } from 'vitest'

/** The application's propagator: W3C Trace Context, `traceparent` and `tracestate`. */
const propagator: TextMapPropagator = {
  inject(context, carrier, setter) {
    const span = trace.getSpanContext(context)
    if (span === undefined || !isSpanContextValid(span)) return
    const flags = (span.traceFlags & 0xff).toString(16).padStart(2, '0')
    setter.set(carrier, 'traceparent', `00-${span.traceId}-${span.spanId}-${flags}`)
    const state = span.traceState?.serialize()
    if (state) setter.set(carrier, 'tracestate', state)
  },
  extract: (context) => context,
  fields: () => ['traceparent', 'tracestate'],
}

/** The fields of a `traceparent` header, or `undefined` when there is none. */
function traceparent(value: string | null | undefined) {
  if (value === null || value === undefined) return undefined
  const [version, traceId, parentId, flags] = value.split('-')
  return { version, traceId, parentId, flags }
}

function memoryTracing() {
  const exporter = new InMemorySpanExporter()
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
  return {
    tracer: provider.getTracer('propagation-example'),
    async spans(): Promise<ReadableSpan[]> {
      await provider.forceFlush()
      return exporter.getFinishedSpans()
    },
  }
}

/** What each run carries in its context: its trace carrier and its remote agent. */
type Session = { readonly carrier: TraceCarrier; readonly weather?: A2aConnection }
const isSession = (value: unknown): value is Session =>
  typeof value === 'object' && value !== null && 'carrier' in value

// --- The model provider's side: chat-completions replies, written here by hand ---

const MODEL = 'demo-model'
const BASE_URL = 'https://models.example.invalid/v1'
const chunk = (fields: object) =>
  `data: ${JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 7258118400, model: MODEL, ...fields })}\n\n`
const choice = (delta: object, finishReason: string | null) =>
  chunk({ choices: [{ index: 0, delta, logprobs: null, finish_reason: finishReason }] })
const usage = chunk({
  choices: [],
  usage: { prompt_tokens: 40, completion_tokens: 8, total_tokens: 48 },
})
const toolReply = (id: string, city: string) =>
  choice({ role: 'assistant', content: null }, null) +
  choice(
    {
      tool_calls: [
        {
          index: 0,
          id,
          type: 'function',
          function: { name: 'weather', arguments: JSON.stringify({ message: city }) },
        },
      ],
    },
    null,
  ) +
  choice({}, 'tool_calls') +
  `${usage}data: [DONE]\n\n`
const textReply = (text: string) =>
  choice({ role: 'assistant', content: text }, null) +
  choice({}, 'stop') +
  `${usage}data: [DONE]\n\n`

const WEATHER_SCHEMA = {
  type: 'object',
  properties: {
    message: { type: 'string', description: 'The message to send to the remote agent' },
  },
  required: ['message'],
  additionalProperties: false,
}
const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'weather',
      description: 'Weather: Answers questions about the weather.',
      parameters: WEATHER_SCHEMA,
    },
  },
]

/** The request bodies the example sends, written here by hand, and the reply to each. */
function exchanges(city: string): Cassette[] {
  const user = { role: 'user', content: `Weather in ${city}?` }
  const call = {
    role: 'assistant',
    content: null,
    tool_calls: [
      {
        id: `call_${city}`,
        type: 'function',
        function: { name: 'weather', arguments: JSON.stringify({ message: city }) },
      },
    ],
  }
  // The remote agent's message reaches the model as the tool's output, `{ text }`, in JSON.
  const result = {
    role: 'tool',
    tool_call_id: `call_${city}`,
    content: JSON.stringify({ text: `Sunny in ${city}.` }),
  }
  const body = (messages: object[]) =>
    JSON.stringify({
      model: MODEL,
      messages,
      tools: TOOLS,
      tool_choice: 'auto',
      stream: true,
      stream_options: { include_usage: true },
    })
  const request = (messages: object[]) => ({
    method: 'POST',
    url: `${BASE_URL}/chat/completions`,
    headers: {},
    body: body(messages),
  })
  const response = (text: string) => ({
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    body: text,
  })
  return [
    { request: request([user]), response: response(toolReply(`call_${city}`, city)) },
    {
      request: request([user, call, result]),
      response: response(textReply(`It is sunny in ${city}.`)),
    },
  ]
}

const folder = await mkdtemp(join(tmpdir(), 'lugos-trace-propagation-'))
afterAll(() => rm(folder, { recursive: true, force: true }))

// --- The remote agent's side: an A2A agent answering in process, written here by hand ---

const card = {
  name: 'Weather',
  description: 'Answers questions about the weather.',
  supportedInterfaces: [
    { url: 'http://weather.test/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
  ],
}
type Sent = { readonly url: string; readonly method: string; readonly headers: Headers }

/** The remote agent: records each request, serves its card, and answers each message. */
function weatherAgent(sent: Sent[]) {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    sent.push({ url: request.url, method: request.method, headers: request.headers })
    if (request.method === 'GET') return Response.json(card)
    // A JSON-RPC SendMessage: the city is the text of the message's first part.
    const { id, params } = JSON.parse(await request.text())
    const city: string = params.message.parts[0].text
    const message = {
      messageId: `m-${city}`,
      role: 'ROLE_AGENT',
      parts: [{ text: `Sunny in ${city}.` }],
    }
    return Response.json({ jsonrpc: '2.0', id, result: { message } })
  }
}

/** The span of `spans` named `name` in the trace `traceId`. */
const spanOf = (spans: readonly ReadableSpan[], traceId: string, name: string, step?: number) =>
  spans.find(
    (span) =>
      span.spanContext().traceId === traceId &&
      span.name === name &&
      (step === undefined || span.attributes['lugos.step'] === step),
  )

describe('trace context on the application’s own requests', () => {
  it('FR-GOV25: given tracedAgent with carrier returning the per-run traceCarrier of each run context, a hand-written W3C propagator, per-run provider-http models whose headers return the carrier’s headers over a hand-written cassette through a recording fetch, a per-run A2A connection whose headers return them against an in-process A2A agent, and two runs made concurrently, when each run makes two model calls and one A2A tool call, then each model request’s traceparent has version 00, its run’s trace id and that step’s chat span as parent, the A2A request its run’s trace id and the agent span as parent, and the runs keep their own trace ids', async () => {
    const cassettes = [...exchanges('Lyon'), ...exchanges('Nantes')]
    for (const [index, cassette] of cassettes.entries()) {
      const name = `${String(index + 1).padStart(3, '0')}-post-v1-chat-completions.json`
      await writeFile(join(folder, name), JSON.stringify(cassette, null, 2))
    }
    const replay = recordReplay({ dir: folder, mode: 'replay' })
    const modelRequests: Request[] = []
    const provider = (carrier: TraceCarrier) =>
      httpProvider({
        name: 'demo',
        baseURL: BASE_URL,
        maxRetries: 0,
        headers: () => carrier.headers(),
        fetch: (input, init) => {
          const request = new Request(input, init)
          modelRequests.push(request.clone())
          return replay(request)
        },
      })
    const a2aRequests: Sent[] = []

    // One agent; its remote-agent tool calls the run's own connection.
    const weather: Tool<unknown, Session> = {
      name: 'weather',
      description: 'Weather: Answers questions about the weather.',
      inputSchema: WEATHER_SCHEMA,
      effect: 'read',
      execute: (input, ctx) =>
        ctx.context.weather?.tool.execute(input, ctx) ?? { error: 'no remote agent' },
    }
    const tracing = memoryTracing()
    const agent = tracedAgent(
      defineAgent<Session>({
        name: 'assistant',
        // Each run passes its own model with this id: one provider per run, for its carrier.
        model: fakeModel([], { id: `demo:${MODEL}` }),
        tools: [weather],
        budget: { maxSteps: 3 },
      }),
      { tracer: tracing.tracer, carrier: ({ context }) => context?.carrier },
    )
    const run = async (city: string) => {
      const carrier = traceCarrier(propagator)
      // A connection per run, so that its headers read this run's carrier.
      const connection = await connectA2a({
        url: 'http://weather.test',
        fetch: weatherAgent(a2aRequests),
        headers: () => carrier.headers(),
        effect: 'read',
      })
      const model = provider(carrier).chat(MODEL)
      return agent.run(`Weather in ${city}?`, { context: { carrier, weather: connection }, model })
        .result
    }
    const results = await Promise.all([run('Lyon'), run('Nantes')])
    expect(results.map((result) => result.output)).toEqual([
      'It is sunny in Lyon.',
      'It is sunny in Nantes.',
    ])
    const spans = await tracing.spans()

    const traces = new Set<string>()
    for (const city of ['Lyon', 'Nantes']) {
      const mine = await Promise.all(
        modelRequests.map(async (request) => ({ request, body: await request.clone().text() })),
      ).then((all) => all.filter(({ body }) => body.includes(`Weather in ${city}?`)))
      expect(mine).toHaveLength(2)
      const traceId = traceparent(mine[0]?.request.headers.get('traceparent'))?.traceId ?? ''
      traces.add(traceId)
      for (const [index, { request }] of mine.entries()) {
        const chat = spanOf(spans, traceId, `chat ${MODEL}`, index + 1)
        expect(traceparent(request.headers.get('traceparent'))).toEqual({
          version: '00',
          traceId,
          parentId: chat?.spanContext().spanId,
          flags: '01',
        })
      }
      const sentMessage = a2aRequests.filter(
        (each) =>
          each.method === 'POST' &&
          traceparent(each.headers.get('traceparent'))?.traceId === traceId,
      )
      expect(sentMessage).toHaveLength(1)
      expect(traceparent(sentMessage[0]?.headers.get('traceparent'))).toEqual({
        version: '00',
        traceId,
        parentId: spanOf(spans, traceId, 'invoke_agent assistant')?.spanContext().spanId,
        flags: '01',
      })
    }
    expect(traces.size).toBe(2)
    // Each card was read at connection, outside any run: with no traceparent.
    const cards = a2aRequests.filter((each) => each.method === 'GET')
    expect(cards.map((each) => each.headers.get('traceparent'))).toEqual([null, null])
  })

  it('FR-GOV26: given connectMcp with meta returning the carrier’s headers from the run context, against an in-process MCP server built with the official server SDK that records each request’s params._meta, and a tool whose call takes one input-required round, then meta returning {}, then meta returning progressToken and a key starting with io.modelcontextprotocol/, when a traced run calls the tool for each, then each tools/call request, the round’s included, holds an unprefixed _meta.traceparent with the run’s trace id and the agent span’s id; with {} no key is added; each reserved key fails the tool call with a result naming it and is never sent', async () => {
    const metas: (Readonly<Record<string, unknown>> | undefined)[] = []
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'forecaster', version: '1.0.0' })
      server.registerTool('forecast', { description: 'Gives the forecast.' }, (ctx) =>
        ctx.mcpReq.inputResponses === undefined
          ? {
              resultType: 'input_required',
              inputRequests: {
                city: {
                  method: 'elicitation/create',
                  params: {
                    mode: 'form',
                    message: 'Which city?',
                    requestedSchema: {
                      type: 'object',
                      properties: { city: { type: 'string' } },
                      required: ['city'],
                    },
                  },
                },
              },
            }
          : { content: [{ type: 'text', text: 'Sunny.' }] },
      )
      return server
    })
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init)
      const text = await request.clone().text()
      const message = text === '' ? {} : JSON.parse(text)
      if (message.method === 'tools/call') metas.push(message.params?._meta)
      return handler.fetch(request)
    }

    /** Runs a traced agent that calls forecast, answering every question: its tool results. */
    const forecastWith = async (meta: (carrier: TraceCarrier) => Record<string, string>) => {
      const connection = await connectMcp({
        url: 'http://forecaster.test/mcp',
        fetch,
        effects: { forecast: 'read' },
        // The tool context holds the run's context, as the application passed it.
        meta: ({ context }) => (isSession(context) ? meta(context.carrier) : {}),
      })
      const tracing = memoryTracing()
      const agent = tracedAgent(
        defineAgent<Session>({
          name: 'forecaster',
          model: fakeModel([
            [
              { type: 'tool-call', callId: 'c1', name: 'forecast', input: '{}' },
              { type: 'finish', finishReason: { unified: 'tool-calls' } },
            ],
            [
              { type: 'text-delta', delta: 'Done.' },
              { type: 'finish', finishReason: { unified: 'stop' } },
            ],
          ]),
          tools: connection.tools,
          budget: { maxSteps: 2 },
        }),
        { tracer: tracing.tracer, carrier: ({ context }) => context?.carrier },
      )
      const results: ToolResult[] = []
      const agentSpans: string[] = []
      let handle = agent.run('Forecast?', { context: { carrier: traceCarrier(propagator) } })
      for (;;) {
        for await (const event of handle)
          if (event.type === 'tool.result') results.push(event.result)
        const { stopReason, state } = await handle.result
        const spans = await tracing.spans()
        agentSpans.push(
          ...spans
            .filter((span) => span.name === 'invoke_agent forecaster')
            .map((span) => `${span.spanContext().traceId}/${span.spanContext().spanId}`)
            .filter((id) => !agentSpans.includes(id)),
        )
        if (stopReason !== 'interrupted' || state === undefined) break
        const approvals = Object.fromEntries(
          state.approvals.map(({ requestId }) => [
            requestId,
            { answer: 'approved' as const, content: { city: 'Lyon' } satisfies JsonValue },
          ]),
        )
        handle = agent.run(undefined, {
          resume: state,
          approvals,
          context: { carrier: traceCarrier(propagator) },
        })
      }
      await connection.close()
      return { results, agentSpans }
    }

    // The carrier's headers: one tools/call per execution, the round's included.
    const traced = await forecastWith((carrier) => ({ ...carrier.headers() }))
    expect(traced.results.map((result) => result.output)).toEqual([
      [{ type: 'text', text: 'Sunny.' }],
    ])
    expect(metas).toHaveLength(2)
    expect(traced.agentSpans).toHaveLength(2)
    for (const [index, meta] of metas.entries()) {
      const [traceId, spanId] = traced.agentSpans[index]?.split('/') ?? []
      const value = meta?.traceparent
      expect(traceparent(typeof value === 'string' ? value : undefined)).toEqual({
        version: '00',
        traceId,
        parentId: spanId,
        flags: '01',
      })
    }

    // An empty meta adds no key: each request holds only the keys the MCP client SDK sets itself.
    metas.length = 0
    await forecastWith(() => ({}))
    expect(metas).toHaveLength(2)
    for (const meta of metas) {
      const added = Object.keys(meta ?? {}).filter(
        (key) => !key.startsWith('io.modelcontextprotocol/'),
      )
      expect(added).toEqual([])
    }

    // A key the protocol reserves fails the tool call, naming the key, and nothing is sent.
    // The protocol reserves every prefix whose second label is modelcontextprotocol or mcp.
    for (const reserved of [
      'progressToken',
      'io.modelcontextprotocol/related-task',
      'dev.mcp/key',
      'org.modelcontextprotocol.api/key',
      'com.mcp.tools/key',
    ]) {
      metas.length = 0
      const refused = await forecastWith(() => ({ [reserved]: 'x' }))
      expect(refused.results).toHaveLength(1)
      expect(refused.results[0]?.kind).toBe('error')
      expect(JSON.stringify(refused.results[0]?.output)).toContain(reserved)
      expect(metas).toEqual([])
    }
    // A prefix whose second label is another, mcp further on included, is the caller's.
    metas.length = 0
    await forecastWith(() => ({ 'com.example.mcp/key': 'x', 'mcp.key': 'y' }))
    expect(metas.map((meta) => [meta?.['com.example.mcp/key'], meta?.['mcp.key']])).toEqual([
      ['x', 'y'],
      ['x', 'y'],
    ])
  })

  it('FR-GOV27: given tracedAgent without carrier and a provider-http model whose headers read a carrier no run filled, and a carrier whose run ended, when a traced run’s model requests are recorded and each carrier’s headers() is called, then no request holds a traceparent, both carriers give {}, and the otel source calls no context or propagation global', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lugos-trace-propagation-none-'))
    const [first] = exchanges('Brest')
    await writeFile(join(dir, '001-post-v1-chat-completions.json'), JSON.stringify(first))
    const replay = recordReplay({ dir, mode: 'replay' })
    const unfilled = traceCarrier(propagator)
    const sent: Request[] = []
    const model = httpProvider({
      name: 'demo',
      baseURL: BASE_URL,
      maxRetries: 0,
      headers: () => unfilled.headers(),
      fetch: (input, init) => {
        const request = new Request(input, init)
        sent.push(request.clone())
        return replay(request)
      },
    }).chat(MODEL)
    const weather: Tool = {
      name: 'weather',
      description: 'Weather: Answers questions about the weather.',
      inputSchema: WEATHER_SCHEMA,
      effect: 'read',
      execute: () => 'Sunny.',
    }
    const tracing = memoryTracing()
    const agent = tracedAgent(
      defineAgent({ name: 'assistant', model, tools: [weather], budget: { maxSteps: 1 } }),
      { tracer: tracing.tracer },
    )
    await agent.run('Weather in Brest?').result
    await rm(dir, { recursive: true, force: true })
    expect(sent).toHaveLength(1)
    expect(sent.map((request) => request.headers.get('traceparent'))).toEqual([null])
    expect(unfilled.headers()).toEqual({})

    const ended = traceCarrier(propagator)
    const during: (string | undefined)[] = []
    const once = tracedAgent(
      defineAgent({
        name: 'assistant',
        model: {
          id: 'demo:demo-model',
          stream: (request) => {
            during.push(ended.headers().traceparent)
            return fakeModel([[{ type: 'finish', finishReason: { unified: 'stop' } }]]).stream(
              request,
            )
          },
        },
        budget: { maxSteps: 1 },
      }),
      { tracer: tracing.tracer, carrier: () => ended },
    )
    await once.run('Hi').result
    expect(traceparent(during[0])?.version).toBe('00')
    expect(ended.headers()).toEqual({})

    // The otel source references neither the context nor the propagation API of
    // @opentelemetry/api: lugos never reads or sets a global context or propagator.
    const source = join(import.meta.dirname, '../../packages/otel/src')
    const files = (await readdir(source, { recursive: true })).filter((name) =>
      name.endsWith('.ts'),
    )
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const text = await readFile(join(source, file), 'utf8')
      expect(text).not.toMatch(/\b(context|propagation)\.[a-zA-Z]+\(/)
      expect(text).not.toMatch(
        /\{[^}]*\b(context|propagation)\b[^}]*\}\s*from '@opentelemetry\/api'/,
      )
    }
  })
})
