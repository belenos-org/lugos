// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-OT5 (ADR 0010, section 5): the traced agent changes no event and no result, ends its spans
// when its consumer breaks out, traces a run consumed only through `result`, and is served by the
// AG-UI handler unchanged, read by the official client in process.
import { aguiHandler } from '@lugos/ag-ui'
import { fakeModel, fixedClock } from '@lugos/testing'
import type { ReadableSpan } from '@opentelemetry/sdk-trace'
import { describe, expect, it } from 'vitest'
import { tracedAgent } from '../../src/index.ts'
import { runClient } from '../support/client.ts'
import { agentOver, collect, memoryTracing, named, only, reply, tool } from '../support/tracing.ts'

/** A fresh agent that calls a tool, then answers in three deltas. */
const toolThenText = () =>
  agentOver(
    fakeModel([
      reply(['Looking.'], [{ callId: 'call-1', name: 'lookup' }]),
      reply(['The ', 'answer', '.']),
    ]),
    { tools: [tool('lookup')] },
  )

/** What two runs' spans can share: everything but their random ids. */
function shape(spans: readonly ReadableSpan[]) {
  const root = only(spans, 'invoke_agent reader').spanContext().spanId
  return spans.map((span) => ({
    name: span.name,
    kind: span.kind,
    child: span.parentSpanContext?.spanId === root,
    attributes: span.attributes,
    status: span.status,
    times: [span.startTime, span.endTime],
  }))
}

describe('FR-OT5 the wrapper is transparent', () => {
  it("FR-OT5: given the same run traced and untraced, a traced run broken out of after its first text.delta, a traced run consumed only by awaiting result and the AG-UI handler serving a traced agent, when they run, then the traced events and results equal the untraced ones, the broken run ends aborted with its agent span's lugos.stop_reason 'aborted' and the step's chat span ended, the result-only run exports the same spans as the iterated one, and the served run's spans are exported while the client completes the stream", async () => {
    // Traced and untraced: the same events and the same result.
    const tracing = memoryTracing()
    const plainHandle = toolThenText().run('Go')
    const plainEvents = await collect(plainHandle)
    const tracedHandle = tracedAgent(toolThenText(), { tracer: tracing.tracer }).run('Go')
    const tracedEvents = await collect(tracedHandle)
    expect(tracedEvents).toEqual(plainEvents)
    expect(await tracedHandle.result).toEqual(await plainHandle.result)
    expect((await tracing.spans()).length).toBe(4)
    tracing.reset()

    // Broken out of after the first text.delta: aborted, every span ended.
    const broken = tracedAgent(agentOver(fakeModel([reply(['One ', 'two ', 'three.'])])), {
      tracer: tracing.tracer,
    }).run('Count')
    for await (const event of broken) {
      if (event.type === 'text.delta') break
    }
    expect(await broken.result).toMatchObject({ stopReason: 'aborted' })
    let spans = await tracing.spans()
    expect(only(spans, 'invoke_agent reader').attributes['lugos.stop_reason']).toBe('aborted')
    expect(named(spans, 'chat ')).toHaveLength(1)
    expect(tracing.counts.started).toBe(tracing.counts.ended)
    tracing.reset()

    // Consumed only through `result`: the same spans as an iterated run.
    const iterated = tracedAgent(toolThenText(), {
      tracer: tracing.tracer,
      clock: fixedClock(5_000, 10),
    }).run('Go')
    await collect(iterated)
    const iteratedSpans = shape(await tracing.spans())
    tracing.reset()
    const resultOnly = tracedAgent(toolThenText(), {
      tracer: tracing.tracer,
      clock: fixedClock(5_000, 10),
    }).run('Go')
    expect(await resultOnly.result).toEqual(await iterated.result)
    spans = await tracing.spans()
    expect(shape(spans)).toEqual(iteratedSpans)
    tracing.reset()

    // Served by the AG-UI handler and read by the official client.
    const handler = aguiHandler({
      agent: tracedAgent(toolThenText(), { tracer: tracing.tracer }),
      start: () => ({ input: 'Go' }),
    })
    const events = await runClient(handler, { threadId: 't1', runId: 'r1' })
    expect(events.at(-1)).toBe('RUN_FINISHED')
    spans = await tracing.spans()
    expect(spans.map((span) => span.name).sort()).toEqual([
      'chat model',
      'chat model',
      'execute_tool lookup',
      'invoke_agent reader',
    ])
    expect(tracing.counts.started).toBe(tracing.counts.ended)
  })
})
