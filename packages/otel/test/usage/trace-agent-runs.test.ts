// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: trace an agent's runs with your own OpenTelemetry tracer.
// The guide's complete program (docs/guides/otel.md, "A complete program") prints the span names,
// the run's token totals and its stop reason. This page shows the span tree, how a model id
// becomes the provider and model attributes, nesting under your own span, and the mistake that
// gives no span at all.
import { defineAgent, type Tool } from '@lugos/core'
import { GEN_AI_SEMCONV, type TraceOptions, tracedAgent } from '@lugos/otel'
import { fakeModel, fixedClock } from '@lugos/testing'
import { ROOT_CONTEXT, SpanKind, trace } from '@opentelemetry/api'
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import { describe, expect, expectTypeOf, it } from 'vitest'

const lookup: Tool = {
  name: 'lookup_order',
  description: 'Look up an order.',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
  effect: 'read',
  execute: () => ({ status: 'shipped' }),
}

describe('trace agent runs', () => {
  it('given an agent wrapped with tracedAgent and my tracer, when a run calls a tool then answers, then one invoke_agent span parents a CLIENT chat span per model call and an execute_tool span per tool call, timed by my clock', async () => {
    // The application's own provider; in production, an exporter to your tracing backend.
    const exporter = new InMemorySpanExporter()
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })

    const agent = defineAgent({
      name: 'support',
      // A model id is `<provider>:<model>`, split on its first ':' only.
      model: fakeModel(
        [
          [
            { type: 'tool-call', callId: 'c1', name: 'lookup_order', input: '{"id":"A-1"}' },
            {
              type: 'finish',
              finishReason: { unified: 'tool-calls' },
              usage: { inputTokens: 80, outputTokens: 12 },
            },
          ],
          [
            { type: 'text-delta', delta: 'Order A-1 ' },
            { type: 'text-delta', delta: 'has shipped.' },
            {
              type: 'finish',
              finishReason: { unified: 'stop' },
              usage: { inputTokens: 110, outputTokens: 7 },
            },
          ],
        ],
        { id: 'local:small-model:3b' },
      ),
      tools: [lookup],
      budget: { maxSteps: 4 },
    })
    const options: TraceOptions = {
      tracer: provider.getTracer('support-app'),
      clock: fixedClock(Date.UTC(2026, 0, 1), 250), // leave it out in production: the system time
    }
    const traced = tracedAgent(agent, options)
    expect(traced.name).toBe('support')

    const result = await traced.run('Where is order A-1?').result
    expect(result.stopReason).toBe('end')
    await provider.forceFlush()

    const spans = exporter.getFinishedSpans()
    const byName = (name: string) => spans.filter((span) => span.name === name)
    // Children end first, the agent span last.
    expect(spans.map((span) => span.name)).toEqual([
      'chat small-model:3b',
      'execute_tool lookup_order',
      'chat small-model:3b',
      'invoke_agent support',
    ])
    const [run] = byName('invoke_agent support')
    const [firstChat, secondChat] = byName('chat small-model:3b')
    const [tool] = byName('execute_tool lookup_order')
    if (!run || !firstChat || !secondChat || !tool) throw new Error('a span is missing')

    expect(run.kind).toBe(SpanKind.INTERNAL)
    expect(run.parentSpanContext).toBeUndefined() // a root span, without the `parent` option
    for (const child of [firstChat, tool, secondChat]) {
      expect(child.parentSpanContext?.spanId).toBe(run.spanContext().spanId)
    }
    expect(run.attributes).toMatchObject({
      'gen_ai.operation.name': 'invoke_agent',
      'gen_ai.agent.name': 'support',
      'gen_ai.request.model': 'small-model:3b',
      'gen_ai.usage.input_tokens': 190, // the run's totals
      'gen_ai.usage.output_tokens': 19,
      'lugos.stop_reason': 'end',
    })
    expect(run.attributes['lugos.run.id']).toEqual(expect.any(String))

    expect(firstChat.kind).toBe(SpanKind.CLIENT)
    expect(firstChat.attributes).toMatchObject({
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'local',
      'gen_ai.request.model': 'small-model:3b',
      'gen_ai.request.stream': true,
      'gen_ai.agent.name': 'support',
      'lugos.step': 1,
      'gen_ai.usage.input_tokens': 80, // this model call's usage
      'gen_ai.usage.output_tokens': 12,
    })
    expect(firstChat.attributes['lugos.stop_reason']).toBeUndefined()
    // In seconds, from the step's start to its first text chunk: one clock tick.
    expect(secondChat.attributes).toMatchObject({
      'lugos.step': 2,
      'gen_ai.response.time_to_first_chunk': 0.25,
      'gen_ai.usage.input_tokens': 110,
    })

    expect(tool.kind).toBe(SpanKind.INTERNAL)
    expect(tool.attributes).toMatchObject({
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': 'lookup_order',
      'gen_ai.tool.call.id': 'c1',
      'gen_ai.tool.type': 'function',
      'gen_ai.agent.name': 'support',
    })
    // Times are your clock's readings as OpenTelemetry HrTime [seconds, nanoseconds].
    // The clock reads once per event, 250 ms apart: the run starts at its first reading, and the
    // first chat span runs from its step's start (+250 ms) to the step's usage (+500 ms).
    const seconds = Date.UTC(2026, 0, 1) / 1000
    expect(run.startTime).toEqual([seconds, 0])
    expect(firstChat.startTime).toEqual([seconds, 250_000_000])
    expect(firstChat.endTime).toEqual([seconds, 500_000_000])
    expect(GEN_AI_SEMCONV).toBe('v0.1.0') // the conventions' version these attributes follow
  })

  it('given my request span as parent and a model that reports no usage, when the traced run ends, then the agent span is a child of my span and the chat span holds no token count, since the count is an estimate', async () => {
    const exporter = new InMemorySpanExporter()
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
    const tracer = provider.getTracer('support-app')
    const agent = defineAgent({
      name: 'support',
      model: fakeModel(
        [
          [
            { type: 'text-delta', delta: 'Hello.' },
            { type: 'finish', finishReason: { unified: 'stop' } },
          ],
        ],
        {
          id: 'local', // an id without ':' is both the provider and the model
        },
      ),
      budget: { maxSteps: 1 },
    })

    // lugos never reads the active context: pass the parent explicitly.
    const request = tracer.startSpan('POST /chat', {}, ROOT_CONTEXT)
    const traced = tracedAgent(agent, { tracer, parent: trace.setSpan(ROOT_CONTEXT, request) })
    const result = await traced.run('Hi').result
    request.end()
    await provider.forceFlush()

    expect(result.usage.estimated).toBe(true)
    const spans = exporter.getFinishedSpans()
    const run = spans.find((span) => span.name === 'invoke_agent support')
    const chat = spans.find((span) => span.name === 'chat local')
    expect(run?.parentSpanContext?.spanId).toBe(request.spanContext().spanId)
    expect(run?.spanContext().traceId).toBe(request.spanContext().traceId)
    expect(chat?.attributes).toMatchObject({
      'gen_ai.provider.name': 'local',
      'gen_ai.request.model': 'local',
    })
    expect(chat?.attributes['gen_ai.usage.input_tokens']).toBeUndefined()
    expect(chat?.attributes['gen_ai.usage.output_tokens']).toBeUndefined()
    // The run's totals still count the estimate.
    expect(run?.attributes['gen_ai.usage.input_tokens']).toBe(result.usage.inputTokens)
  })

  it('given an agent wrapped with tracedAgent, when the application runs the inner agent instead, then no span is recorded, even with a tracer provider registered globally', async () => {
    const exporter = new InMemorySpanExporter()
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
    const agent = defineAgent({
      name: 'support',
      model: fakeModel([
        [
          { type: 'text-delta', delta: 'Hello.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      budget: { maxSteps: 1 },
    })
    try {
      trace.setGlobalTracerProvider(provider)
      const traced = tracedAgent(agent, { tracer: trace.getTracer('support-app') })
      await agent.run('Hi').result // the mistake: the inner agent, not `traced`
      await provider.forceFlush()
      expect(exporter.getFinishedSpans()).toEqual([])

      await traced.run('Hi').result
      await provider.forceFlush()
      expect(exporter.getFinishedSpans().map((span) => span.name)).toEqual([
        'chat model',
        'invoke_agent support',
      ])
    } finally {
      trace.disable()
    }

    // The tracer is required: lugos has no default one. The traced agent has the inner agent's type.
    // The type check is the assertion (typecheck runs on the tests).
    // @ts-expect-error: TraceOptions needs the application's tracer
    const _withoutTracer: TraceOptions = {}
    expectTypeOf(tracedAgent(agent, { tracer: provider.getTracer('x') })).toEqualTypeOf<
      typeof agent
    >()
  })
})
