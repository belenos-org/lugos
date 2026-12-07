// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: use the traced agent wherever an agent goes: iterate its events, await only its result,
// stop it, cancel it, or serve it with a protocol handler.
// The guide (docs/guides/otel.md, "The steps", step 3) states that the traced agent re-yields every
// event unchanged. This page proves it and shows what happens to the spans when a consumer stops.
import { HttpAgent } from '@ag-ui/client'
import { aguiHandler } from '@lugos/ag-ui'
import {
  type Agent,
  type AgentEvent,
  defineAgent,
  LugosError,
  resultFromEvents,
  type Tool,
} from '@lugos/core'
import { tracedAgent } from '@lugos/otel'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import {
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace'
import { describe, expect, it } from 'vitest'

const lookup: Tool = {
  name: 'lookup',
  description: 'Look up an order.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => ({ status: 'shipped' }),
}

/** A fresh agent that calls a tool, then answers in three text chunks. */
const support = (): Agent<unknown, string> =>
  defineAgent({
    name: 'support',
    model: fakeModel([
      [
        { type: 'text-delta', delta: 'Looking.' },
        { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{}' },
        {
          type: 'finish',
          finishReason: { unified: 'tool-calls' },
          usage: { inputTokens: 10, outputTokens: 5 },
        },
      ],
      [
        { type: 'text-delta', delta: 'The ' },
        { type: 'text-delta', delta: 'answer' },
        { type: 'text-delta', delta: '.' },
        {
          type: 'finish',
          finishReason: { unified: 'stop' },
          usage: { inputTokens: 20, outputTokens: 5 },
        },
      ],
    ]),
    tools: [lookup],
    budget: { maxSteps: 4 },
    clock: fixedClock(0), // a fixed clock and sequential ids make two runs comparable
    ids: sequentialIds('run-'),
  })

/** The application's provider, with a processor that counts the spans that start and end. */
function memoryProvider() {
  const exporter = new InMemorySpanExporter()
  const simple = new SimpleSpanProcessor({ exporter })
  const counts = { started: 0, ended: 0 }
  const provider = new TracerProvider({
    spanProcessors: [
      {
        onStart: (span, parent) => {
          counts.started += 1
          simple.onStart(span, parent)
        },
        onEnd: (span) => {
          counts.ended += 1
          simple.onEnd(span)
        },
        forceFlush: () => simple.forceFlush(),
        shutdown: () => simple.shutdown(),
      },
    ],
  })
  return {
    tracer: provider.getTracer('support-app'),
    counts,
    async spans(): Promise<ReadableSpan[]> {
      await provider.forceFlush()
      const spans = exporter.getFinishedSpans()
      exporter.reset()
      return spans
    },
  }
}

describe('use a traced agent like any agent', () => {
  it('FR-OT5: given a run traced and untraced, a traced run broken out of early, one only awaited and one served over AG-UI, when they run, then traced events and results equal untraced ones, the broken run ends aborted with its spans ended, and the awaited and served runs export all their spans', async () => {
    const tracing = memoryProvider()

    // Traced and untraced: the same events and the same result.
    const plain = support().run('Go')
    const plainEvents = []
    for await (const event of plain) plainEvents.push(event)
    const traced = tracedAgent(support(), { tracer: tracing.tracer }).run('Go')
    const tracedEvents = []
    for await (const event of traced) tracedEvents.push(event)
    expect(tracedEvents).toEqual(plainEvents)
    expect(await traced.result).toEqual(await plain.result)
    expect(await tracing.spans()).toHaveLength(4)

    // Breaking out of the events aborts the run, and every span still ends.
    const broken = tracedAgent(support(), { tracer: tracing.tracer }).run('Go')
    for await (const event of broken) {
      if (event.type === 'text.delta') break
    }
    expect((await broken.result).stopReason).toBe('aborted')
    let spans = await tracing.spans()
    expect(
      spans.find((span) => span.name === 'invoke_agent support')?.attributes['lugos.stop_reason'],
    ).toBe('aborted')
    expect(spans.filter((span) => span.name === 'chat model')).toHaveLength(1)
    expect(tracing.counts.started).toBe(tracing.counts.ended)

    // A caller that only awaits `result` gets the same spans as one that iterates.
    const shape = (all: readonly ReadableSpan[]) => {
      const root = all.find((span) => span.name === 'invoke_agent support')?.spanContext().spanId
      return all.map((span) => ({
        name: span.name,
        kind: span.kind,
        child: span.parentSpanContext?.spanId === root,
        attributes: span.attributes,
        status: span.status,
        times: [span.startTime, span.endTime],
      }))
    }
    const timed = () =>
      tracedAgent(support(), { tracer: tracing.tracer, clock: fixedClock(5_000, 10) })
    const iterated = timed().run('Go')
    for await (const _event of iterated) {
      // read every event
    }
    const iteratedSpans = shape(await tracing.spans())
    const resultOnly = timed().run('Go')
    expect(await resultOnly.result).toEqual(await iterated.result)
    spans = await tracing.spans()
    expect(shape(spans)).toEqual(iteratedSpans)

    // Served by the AG-UI handler, read by the official AG-UI client in process (no socket).
    const handler = aguiHandler({
      agent: tracedAgent(support(), { tracer: tracing.tracer }),
      start: () => ({ input: 'Go' }),
    })
    const client = new HttpAgent({
      url: 'http://support.test/agents/support/runs',
      threadId: 't1',
      fetch: (url, init) => handler(new Request(url, init)),
    })
    client.messages.push({ id: 'user-1', role: 'user', content: 'Go' })
    const types: string[] = []
    await client.runAgent({ runId: 'r1' }, { onEvent: ({ event }) => void types.push(event.type) })
    expect(types.at(-1)).toBe('RUN_FINISHED')
    spans = await tracing.spans()
    expect(spans.map((span) => span.name).sort()).toEqual([
      'chat model',
      'chat model',
      'execute_tool lookup',
      'invoke_agent support',
    ])
    expect(tracing.counts.started).toBe(tracing.counts.ended)
  })

  it('given a hand-written agent whose step streams a structured object as object.delta events, when it is traced, then its events and result pass unchanged and the chat span records gen_ai.response.time_to_first_chunk at the first object.delta', async () => {
    const tracing = memoryProvider()
    // Any `Agent` can be traced, such as one that wraps a service streaming a JSON object.
    const events: AgentEvent[] = [
      { type: 'run.started', runId: 'run-1', agent: 'forecast', model: 'local:small' },
      { type: 'step.started', step: 1 },
      { type: 'object.delta', messageId: 'm1', partial: { city: 'Lyon' } },
      { type: 'object.delta', messageId: 'm1', partial: { city: 'Lyon', celsius: 4 } },
      { type: 'usage', usage: { inputTokens: 12, outputTokens: 6 } },
      { type: 'run.finished', stopReason: 'end', output: { city: 'Lyon', celsius: 4 } },
    ]
    const forecast: Agent = {
      name: 'forecast',
      run: () => {
        async function* stream() {
          yield* events
        }
        return {
          [Symbol.asyncIterator]: () => stream(),
          result: Promise.resolve(resultFromEvents(events)),
        }
      },
    }
    // The clock reads 5000 ms at the step's start, then 10 ms more at each event.
    const traced = tracedAgent(forecast, { tracer: tracing.tracer, clock: fixedClock(4_990, 10) })

    const run = traced.run('Weather in Lyon?')
    const seen: AgentEvent[] = []
    for await (const event of run) seen.push(event)

    expect(seen).toEqual(events)
    expect((await run.result).output).toEqual({ city: 'Lyon', celsius: 4 })
    const chat = (await tracing.spans()).find((span) => span.name === 'chat small')
    expect(chat?.attributes['gen_ai.response.time_to_first_chunk']).toBe(0.01)
  })

  it("given a traced run started with the caller's abort signal, when the caller aborts it, or breaks out of its events, then the run ends aborted and its spans end; reading its events twice throws run_consumed, and reading result while iterating leaves every event to the iterator", async () => {
    const tracing = memoryProvider()

    // The caller's signal still cancels the run through the traced agent.
    const controller = new AbortController()
    const cancelled = tracedAgent(support(), { tracer: tracing.tracer }).run('Go', {
      signal: controller.signal,
    })
    for await (const event of cancelled) {
      if (event.type === 'tool.result') controller.abort()
    }
    expect((await cancelled.result).stopReason).toBe('aborted')
    expect(
      (await tracing.spans()).find((span) => span.name === 'invoke_agent support')?.attributes[
        'lugos.stop_reason'
      ],
    ).toBe('aborted')

    // Breaking out aborts the run even when the caller passed a signal of its own.
    const kept = new AbortController()
    const broken = tracedAgent(support(), { tracer: tracing.tracer }).run('Go', {
      signal: kept.signal,
    })
    for await (const event of broken) {
      if (event.type === 'text.delta') break
    }
    expect((await broken.result).stopReason).toBe('aborted')
    expect(kept.signal.aborted).toBe(false) // the caller's own signal is left alone
    await tracing.spans()
    expect(tracing.counts.started).toBe(tracing.counts.ended)

    // A run handle's events can be read once, like any run handle.
    const once = tracedAgent(support(), { tracer: tracing.tracer }).run('Go')
    for await (const _event of once) {
      // read every event
    }
    let thrown: unknown
    try {
      for await (const _event of once) {
        // never reached
      }
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(LugosError)
    expect(thrown).toMatchObject({ code: 'run_consumed' })

    // Reading `result` while iterating, as with any run handle: the iterator still gets every
    // event, and `result` settles once the events are read.
    const plain = support().run('Go')
    const plainEvents = []
    for await (const event of plain) plainEvents.push(event)
    const both = tracedAgent(support(), { tracer: tracing.tracer }).run('Go')
    const events = []
    let early: Promise<unknown> | undefined
    for await (const event of both) {
      events.push(event)
      early ??= both.result
    }
    expect(events).toEqual(plainEvents)
    expect(await early).toEqual(await plain.result)
  })
})
