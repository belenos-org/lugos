// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-GOV25 and FR-GOV27 (ADR 0017, section 9): the per-run trace carrier. The first test is the
// feasibility check of section 9: the carrier is set synchronously by the fold that opens the
// spans and read synchronously by the caller's callbacks, at the moment each model request and
// tool request is made, with no async context. The end-to-end tests over provider-http, A2A and
// MCP are in `examples/trace-propagation/`.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineAgent, type ModelPort, type Tool } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import type { ReadableSpan } from '@opentelemetry/sdk-trace'
import { describe, expect, it } from 'vitest'
import { type TraceCarrier, traceCarrier, tracedAgent } from '../../src/index.ts'
import { traceparent, w3cPropagator } from '../support/propagator.ts'
import { collect, memoryTracing, reply } from '../support/tracing.ts'

type Session = { readonly carrier: TraceCarrier; readonly label: string }
type Seen = {
  readonly label: string
  readonly at: string
  readonly headers: Record<string, string>
}

describe('FR-GOV25 and FR-GOV27 the per-run trace carrier', () => {
  it("FR-GOV25: given tracedAgent with carrier returning each run's traceCarrier(propagator) from its context, a hand-written W3C propagator, per-run models and tools that read the carrier when their request is made, and two runs made concurrently (feasibility check of ADR 0017 section 9), when each run makes two model calls and a batch of two tool calls, then each model request carries its run's trace id and its chat span as parent, each tool request the agent span, and the runs keep their own trace ids", async () => {
    const tracing = memoryTracing()
    const seen: Seen[] = []
    const read = (session: Session, at: string) =>
      seen.push({ label: session.label, at, headers: { ...session.carrier.headers() } })
    const remote = (name: string): Tool<unknown, Session> => ({
      name,
      description: `The ${name} remote agent.`,
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: async (_input, ctx) => {
        await Promise.resolve()
        read(ctx.context, name)
        return { ok: true }
      },
    })
    /** The run's own model, as a caller builds a provider-http model per run. */
    const modelFor = (session: Session): ModelPort => {
      const inner = fakeModel(
        [
          reply(
            ['Asking.'],
            [
              { callId: 'a', name: 'remote_a' },
              { callId: 'b', name: 'remote_b' },
            ],
          ),
          reply(['Done.']),
        ],
        { id: 'prov:mod' },
      )
      let step = 0
      return {
        id: inner.id,
        stream(request) {
          read(session, `model ${++step}`)
          return inner.stream(request)
        },
      }
    }
    const agent = defineAgent<Session>({
      name: 'reader',
      model: fakeModel([], { id: 'prov:mod' }),
      tools: [remote('remote_a'), remote('remote_b')],
      budget: { maxSteps: 4 },
      clock: fixedClock(0),
      ids: sequentialIds('lugos-'),
    })
    const traced = tracedAgent(agent, {
      tracer: tracing.tracer,
      carrier: ({ context }) => context?.carrier,
    })
    const propagator = w3cPropagator()
    const run = (label: string) => {
      const session = { carrier: traceCarrier(propagator), label }
      return collect(traced.run(label, { context: session, model: modelFor(session) }))
    }
    await Promise.all([run('one'), run('two')])
    const spans = await tracing.spans()

    const traces = new Set<string>()
    for (const label of ['one', 'two']) {
      const mine = seen.filter((each) => each.label === label)
      expect(mine.map((each) => each.at).sort()).toEqual([
        'model 1',
        'model 2',
        'remote_a',
        'remote_b',
      ])
      const first = traceparent(mine[0]?.headers ?? {})
      const traceId = first?.traceId ?? ''
      traces.add(traceId)
      const ofRun = spans.filter((span) => span.spanContext().traceId === traceId)
      const agentSpan = ofRun.find((span) => span.name === 'invoke_agent reader')
      const chat = (step: number) =>
        ofRun.find((span: ReadableSpan) => span.attributes['lugos.step'] === step)
      for (const { at, headers } of mine) {
        const parent = at.startsWith('model ') ? chat(Number(at.slice(6))) : agentSpan
        expect(traceparent(headers)).toEqual({
          version: '00',
          traceId,
          parentId: parent?.spanContext().spanId,
          flags: '01',
        })
      }
      expect(ofRun.map((span) => span.name).sort()).toEqual([
        'chat mod',
        'chat mod',
        'execute_tool remote_a',
        'execute_tool remote_b',
        'invoke_agent reader',
      ])
    }
    expect(traces.size).toBe(2)
  })

  it('FR-GOV27: given tracedAgent without carrier, a carrier that no run filled and a carrier whose run ended, when a traced run is made and each carrier is read, then the unfilled and ended carriers give {} and the module source calls neither the context nor the propagation global', async () => {
    const tracing = memoryTracing()
    const propagator = w3cPropagator()
    const unfilled = traceCarrier(propagator)
    const ended = traceCarrier(propagator)
    const headersAtModel: Record<string, string>[] = []
    const model: ModelPort = {
      id: 'prov:mod',
      stream(request) {
        headersAtModel.push({ ...unfilled.headers() })
        return fakeModel([reply(['Hi.'])], { id: 'prov:mod' }).stream(request)
      },
    }
    const agent = defineAgent({ name: 'reader', model, budget: { maxSteps: 2 } })
    await collect(tracedAgent(agent, { tracer: tracing.tracer }).run('Hi'))
    expect(headersAtModel).toEqual([{}])
    expect(unfilled.headers()).toEqual({})

    let during: Record<string, string> = {}
    const filling: ModelPort = {
      id: 'prov:mod',
      stream(request) {
        during = { ...ended.headers() }
        return fakeModel([reply(['Hi.'])], { id: 'prov:mod' }).stream(request)
      },
    }
    const second = defineAgent({ name: 'reader', model: filling, budget: { maxSteps: 2 } })
    await collect(tracedAgent(second, { tracer: tracing.tracer, carrier: () => ended }).run('Hi'))
    expect(traceparent(during)?.version).toBe('00')
    expect(ended.headers()).toEqual({})

    // No global context or propagation API: the carrier is set by the fold, never made active.
    const sources = join(import.meta.dirname, '../../src')
    const files = await readdir(sources, { recursive: true })
    for (const file of files.filter((name) => name.endsWith('.ts'))) {
      const text = await readFile(join(sources, file), 'utf8')
      expect(text).not.toMatch(/\b(context|propagation)\.[a-zA-Z]+\(/)
      expect(text).not.toMatch(
        /import\s*\{[^}]*\b(context|propagation)\b[^}]*\}\s*from '@opentelemetry\/api'/,
      )
    }
  })
})
