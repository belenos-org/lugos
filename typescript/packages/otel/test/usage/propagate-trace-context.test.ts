// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: put the run's trace context on your own outbound requests (model, remote agent, MCP).
// Each run gets its own `traceCarrier`, built on your propagator and passed in the run context;
// `tracedAgent` fills it as the run's spans open and close, and your request callbacks read its
// `headers()`. A carrier outside a run gives `{}`. The propagator below is a minimal W3C Trace
// Context one; in production, pass the one your OpenTelemetry setup already uses.
import { defineAgent, type ModelPort } from '@lugos/core'
import { type TraceCarrier, traceCarrier, tracedAgent } from '@lugos/otel'
import { fakeModel } from '@lugos/testing'
import { isSpanContextValid, type TextMapPropagator, trace } from '@opentelemetry/api'
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import { describe, expect, expectTypeOf, it } from 'vitest'

const w3c: TextMapPropagator = {
  inject(context, carrier, setter) {
    const span = trace.getSpanContext(context)
    if (span === undefined || !isSpanContextValid(span)) return
    setter.set(carrier, 'traceparent', `00-${span.traceId}-${span.spanId}-01`)
  },
  extract: (context) => context,
  fields: () => ['traceparent'],
}

type Session = { readonly carrier: TraceCarrier }

describe('propagate the trace context', () => {
  it("given a run whose context holds a traceCarrier that tracedAgent fills, when the run's model makes its request, then the request reads the traceparent of the run's chat span, and the carrier gives {} before and after the run", async () => {
    const exporter = new InMemorySpanExporter()
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
    const sent: Readonly<Record<string, string>>[] = []

    // A model built per run: its requests read the run's carrier, as provider-http's `headers`
    // option would (`headers: () => carrier.headers()`).
    const modelFor = (carrier: TraceCarrier): ModelPort => {
      const replies = fakeModel(
        [
          [
            { type: 'text-delta', delta: 'Hello.' },
            { type: 'finish', finishReason: { unified: 'stop' } },
          ],
        ],
        { id: 'demo:demo-model' },
      )
      return {
        id: replies.id,
        stream: (request) => {
          sent.push(carrier.headers())
          return replies.stream(request)
        },
      }
    }
    const agent = tracedAgent(
      defineAgent<Session>({
        name: 'support',
        model: fakeModel([], { id: 'demo:demo-model' }),
        budget: { maxSteps: 1 },
      }),
      { tracer: provider.getTracer('app'), carrier: ({ context }) => context?.carrier },
    )

    const carrier = traceCarrier(w3c)
    expect(carrier.headers()).toEqual({}) // no run has filled it yet
    await agent.run('Hi', { context: { carrier }, model: modelFor(carrier) }).result
    expect(carrier.headers()).toEqual({}) // the run ended: nothing to propagate

    await provider.forceFlush()
    const chat = exporter.getFinishedSpans().find((span) => span.name === 'chat demo-model')
    const { traceId, spanId } = chat?.spanContext() ?? {}
    expect(sent).toEqual([{ traceparent: `00-${traceId}-${spanId}-01` }])
    expectTypeOf(carrier.headers()).toEqualTypeOf<Readonly<Record<string, string>>>()
  })
})
