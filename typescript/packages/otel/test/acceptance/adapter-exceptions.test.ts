// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// lugos-9tm.7: an exception of the caller's tracer, meter or redact stays out of the run.
// Instrumentation must not break the application it observes, and a run's `result` never
// rejects: the run ends as it would untraced, every span started is ended, and content that
// `redact` could not redact is left out rather than recorded as it is.
import { defineAgent } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import type { Meter, Span, Tracer } from '@opentelemetry/api'
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import { describe, expect, it } from 'vitest'
import { type Redact, tracedAgent } from '../../src/index.ts'
import { memoryMeter } from '../support/metrics.ts'

const SECRET = '4111111111111111'
const CONTENT = [
  'gen_ai.input.messages',
  'gen_ai.output.messages',
  'gen_ai.tool.call.arguments',
  'gen_ai.tool.call.result',
]

function agent() {
  return defineAgent({
    name: 'reader',
    model: fakeModel([
      [
        {
          type: 'tool-call',
          callId: 'c1',
          name: 'lookup',
          input: JSON.stringify({ card: SECRET }),
        },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: `Card ${SECRET}.` },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ]),
    tools: [
      {
        name: 'lookup',
        description: 'Looks a card up.',
        inputSchema: { type: 'object' },
        effect: 'read',
        execute: () => ({ card: SECRET }),
      },
    ],
    budget: { maxSteps: 2 },
  })
}

function recording() {
  const exporter = new InMemorySpanExporter()
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
  return { exporter, tracer: provider.getTracer('app') }
}

/** A tracer over `tracer` whose spans throw after each call `failing` names. */
function failing(tracer: Tracer, calls: readonly string[]): { tracer: Tracer; started: Span[] } {
  const started: Span[] = []
  const wrap = (span: Span): Span =>
    new Proxy(span, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver)
        if (typeof value !== 'function') return value
        return (...args: unknown[]) => {
          const out = Reflect.apply(value, target, args)
          if (calls.includes(String(key))) throw new Error('the exporter is down')
          return out === target ? receiver : out
        }
      },
    })
  return {
    started,
    tracer: {
      startSpan(name, options, context) {
        const span = tracer.startSpan(name, options, context)
        started.push(span)
        if (calls.includes('startSpan') && name.startsWith('execute_tool')) {
          throw new Error('the exporter is down')
        }
        return wrap(span)
      },
      startActiveSpan: tracer.startActiveSpan.bind(tracer),
    },
  }
}

const down = (): never => {
  throw new Error('the exporter is down')
}
/** A meter whose instruments throw on each value. */
const raisingMeter: Meter = {
  ...memoryMeter().meter,
  createCounter: () => ({ add: down }),
  createHistogram: () => ({ record: down }),
}

describe('the caller adapters cannot break a traced run', () => {
  it('given a tracer whose spans throw on every call, when a traced run with a tool call ends, then its result resolves and every span the tracer started is ended', async () => {
    const { exporter, tracer } = recording()
    const wrapped = failing(tracer, ['setAttributes', 'setStatus', 'end'])
    const result = await tracedAgent(agent(), { tracer: wrapped.tracer }).run('Find it.').result
    expect(result.stopReason).toBe('end')
    expect(result.output).toBe(`Card ${SECRET}.`)
    expect(exporter.getFinishedSpans()).toHaveLength(wrapped.started.length)
  })

  it('given a tracer whose startSpan throws for tool spans, when a traced run with a tool call ends, then its result resolves and every other span is ended', async () => {
    const { exporter, tracer } = recording()
    const wrapped = failing(tracer, ['startSpan'])
    const result = await tracedAgent(agent(), { tracer: wrapped.tracer }).run('Find it.').result
    expect(result.stopReason).toBe('end')
    const names = exporter.getFinishedSpans().map((span) => span.name)
    expect(names.sort()).toEqual(['chat model', 'chat model', 'invoke_agent reader'])
  })

  it('given a meter whose instruments throw, when a traced run ends, then its result resolves and every span is ended', async () => {
    const { exporter, tracer } = recording()
    const traced = tracedAgent(agent(), { tracer, meter: raisingMeter })
    const result = await traced.run('Find it.').result
    expect(result.stopReason).toBe('end')
    expect(exporter.getFinishedSpans()).toHaveLength(4)
  })

  it("given content 'span' and a redact that throws on tool results, when a traced run ends, then its result resolves, every span is ended, the tool result is left out and the other content is redacted", async () => {
    const { exporter, tracer } = recording()
    const redact: Redact = (text, where) => {
      if (where === 'tool.result') throw new Error('the detector is down')
      return text.replaceAll(SECRET, '[card]')
    }
    const traced = tracedAgent(agent(), { tracer, content: 'span', redact })
    const result = await traced.run(`Find ${SECRET}.`).result
    expect(result.stopReason).toBe('end')
    const spans = exporter.getFinishedSpans()
    expect(spans).toHaveLength(4)
    expect(JSON.stringify(spans.map((span) => span.attributes))).not.toContain(SECRET)
    const lookup = spans.find((span) => span.name === 'execute_tool lookup')?.attributes
    expect(lookup).not.toHaveProperty('gen_ai.tool.call.result')
    expect(lookup?.['gen_ai.tool.call.arguments']).toEqual({ card: '[card]' })
  })

  it("given content 'span' and a redact that always throws, when a traced run ends, then its result resolves, every span is ended and no content attribute is recorded", async () => {
    const { exporter, tracer } = recording()
    const redact: Redact = () => {
      throw new Error('the detector is down')
    }
    const traced = tracedAgent(agent(), { tracer, content: 'span', redact })
    const result = await traced.run(`Find ${SECRET}.`).result
    expect(result.stopReason).toBe('end')
    const spans = exporter.getFinishedSpans()
    expect(spans).toHaveLength(4)
    for (const span of spans)
      for (const key of CONTENT) expect(span.attributes).not.toHaveProperty(key)
  })
})
