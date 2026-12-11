// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-GOV21 to FR-GOV23 (ADR 0017, section 8): the GenAI metrics of `v0.1.0`, recorded through the
// caller's `Meter` by a second fold over the events that the spans already fold.
import {
  type Clock,
  defineAgent,
  LugosError,
  type OutputSchema,
  type SerializedRunState,
  type Tool,
  toolError,
} from '@lugos/core'
import { fakeModel, fixedClock, memoryConversationStore, sequentialIds } from '@lugos/testing'
import { SpanStatusCode } from '@opentelemetry/api'
import type { ReadableSpan } from '@opentelemetry/sdk-trace'
import { describe, expect, it } from 'vitest'
import { tracedAgent } from '../../src/index.ts'
import { INSTRUMENTS, memoryMeter } from '../support/metrics.ts'
import { agentOver, collect, memoryTracing, named, only, reply, tool } from '../support/tracing.ts'

const INFERENCE = {
  'gen_ai.operation.name': 'chat',
  'gen_ai.provider.name': 'prov',
  'gen_ai.request.model': 'mod',
}
const AGENT = {
  'gen_ai.operation.name': 'invoke_agent',
  'gen_ai.agent.name': 'reader',
  'gen_ai.request.model': 'mod',
}
const UNKNOWN = { 'gen_ai.token.modality': 'unknown' }
const M = 'gen_ai.client.inference.'

/** A span's duration in seconds, from the SDK's `[seconds, nanoseconds]`. */
function seconds(span: ReadableSpan): number {
  const [s, ns] = span.duration
  return s + ns / 1e9
}

/** A clock that moves one millisecond per read. */
const ticking = (): Clock => fixedClock(1_000, 1)

/** The spans as data, ids and SDK internals aside, in the order they ended. */
function shape(spans: readonly ReadableSpan[]) {
  return spans.map((span) => ({
    name: span.name,
    kind: span.kind,
    attributes: span.attributes,
    start: span.startTime,
    end: span.endTime,
    status: span.status,
    events: span.events,
    parent: spans.find((each) => each.spanContext().spanId === span.parentSpanContext?.spanId)
      ?.name,
  }))
}

describe('FR-GOV21 to FR-GOV23 GenAI metrics', () => {
  it('FR-GOV21: given a hand-written Meter, when tracedAgent(agent, { tracer, meter }) is called then two runs are made, and the same runs are traced without meter, then the 14 instruments of v0.1.0 are created once at the call with their names, kinds, units and bucket advice, the runs create none, and the spans deep-equal those traced without meter', async () => {
    const scripted = () =>
      agentOver(
        fakeModel(
          [reply(['Hi'], [{ callId: 'c1', name: 'lookup' }]), reply(['Done.']), reply(['Again.'])],
          { id: 'prov:mod' },
        ),
        { tools: [tool('lookup')] },
      )
    const metered = memoryMeter()
    const withMeter = memoryTracing()
    const agent = tracedAgent(scripted(), {
      tracer: withMeter.tracer,
      meter: metered.meter,
      clock: ticking(),
    })
    const expected = INSTRUMENTS.map(({ name, kind, unit, buckets }) => ({
      name,
      kind,
      options:
        buckets === undefined ? { unit } : { unit, advice: { explicitBucketBoundaries: buckets } },
    }))
    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)
    expect(metered.created).toHaveLength(14)
    expect(metered.created.toSorted(byName)).toEqual(expected.toSorted(byName))

    await collect(agent.run('First'))
    await collect(agent.run('Second'))
    expect(metered.created).toHaveLength(14)
    expect(metered.measurements.length).toBeGreaterThan(0)

    const withoutMeter = memoryTracing()
    const plain = tracedAgent(scripted(), { tracer: withoutMeter.tracer, clock: ticking() })
    await collect(plain.run('First'))
    await collect(plain.run('Second'))
    expect(shape(await withoutMeter.spans())).toEqual(shape(await withMeter.spans()))
  })

  it("FR-GOV22: given the fake Meter, a clock that moves one millisecond per read, a model whose first step streams two deltas with exact usage and whose second step is estimated and calls a tool that reports usage, an agent with held text and a model call that fails with a provider error, when the runs are traced with meter, then the inference instruments follow the chat spans, only exact usage is measured, and each measurement's attribute keys are exactly the inference set", async () => {
    const metered = memoryMeter()
    const tracing = memoryTracing()
    const usage = {
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 30,
      cacheWriteInputTokens: 5,
      reasoningTokens: 7,
    }
    const reporting = tool('lookup', (_input, ctx) => {
      ctx.reportUsage?.({ inputTokens: 900, outputTokens: 90 })
      return { ok: true }
    })
    const model = fakeModel(
      [
        reply(['Look', 'ing.'], [{ callId: 'c1', name: 'note' }], usage),
        // No input count: the core charges a worst case, marked estimated.
        reply([], [{ callId: 'c2', name: 'lookup' }], { outputTokens: 4 }),
        reply([], [], {}),
      ],
      { id: 'prov:mod' },
    )
    const agent = agentOver(model, { tools: [tool('note'), reporting] })
    const options = { tracer: tracing.tracer, meter: metered.meter, clock: ticking() }
    await collect(tracedAgent(agent, options).run('Find it.'))
    const spans = await tracing.spans()
    const chats = named(spans, 'chat ').toSorted(
      (a, b) => Number(a.attributes['lugos.step']) - Number(b.attributes['lugos.step']),
    )
    expect(chats).toHaveLength(3)

    const durations = metered.of(`${M}duration`)
    expect(durations.map((each) => each.value)).toEqual(chats.map(seconds))
    const [first] = chats
    expect(metered.of(`${M}time_to_first_chunk`).map((each) => each.value)).toEqual([
      first?.attributes['gen_ai.response.time_to_first_chunk'],
    ])
    expect(metered.of(`${M}time_per_output_chunk`).map((each) => each.value)).toEqual([0.001])
    expect(metered.of(`${M}operation.input_tokens`).map((each) => each.value)).toEqual([100])
    expect(metered.of(`${M}operation.output_tokens`).map((each) => each.value)).toEqual([20])
    for (const [name, value] of [
      ['usage.input_tokens', 100],
      ['usage.output_tokens', 20],
      ['usage.cache_read.input_tokens', 30],
      ['usage.cache_write.input_tokens', 5],
    ] as const) {
      expect(metered.of(`${M}${name}`)).toEqual([
        { name: `${M}${name}`, value, attributes: { ...INFERENCE, ...UNKNOWN } },
      ])
    }
    expect(metered.of(`${M}usage.reasoning.output_tokens`)).toEqual([
      { name: `${M}usage.reasoning.output_tokens`, value: 7, attributes: INFERENCE },
    ])
    for (const each of metered.measurements.filter(
      (measurement) => !measurement.name.startsWith(`${M}usage.`) && measurement.name.startsWith(M),
    )) {
      expect(each.attributes).toEqual(INFERENCE)
    }

    // Held text: its deltas come after the chat span ended, so no chunk time is recorded.
    const held = memoryMeter()
    const heldTracing = memoryTracing()
    const holding = agentOver(fakeModel([reply(['Hel', 'lo'])], { id: 'prov:mod' }), {
      streamText: 'held',
    })
    const heldEvents = await collect(
      tracedAgent(holding, { tracer: heldTracing.tracer, meter: held.meter, clock: ticking() }).run(
        'Hi',
      ),
    )
    // The held text is emitted once the model call has ended, in one delta.
    expect(
      heldEvents.flatMap((event) => (event.type === 'text.delta' ? [event.delta] : [])),
    ).toEqual(['Hello'])
    expect(held.of(`${M}time_to_first_chunk`)).toEqual([])
    expect(held.of(`${M}time_per_output_chunk`)).toEqual([])
    expect(held.of(`${M}duration`).map((each) => each.value)).toEqual([
      seconds(only(await heldTracing.spans(), 'chat mod')),
    ])

    // A failed model call: its duration carries error.type, and no token is measured.
    const failed = memoryMeter()
    const failedTracing = memoryTracing()
    const failing = agentOver(
      fakeModel([[{ type: 'error', error: new LugosError('provider_unavailable', 'down') }]], {
        id: 'prov:mod',
      }),
    )
    await collect(
      tracedAgent(failing, {
        tracer: failedTracing.tracer,
        meter: failed.meter,
        clock: ticking(),
      }).run('Hi'),
    )
    const chat = only(await failedTracing.spans(), 'chat mod')
    expect(failed.of(`${M}duration`)).toEqual([
      {
        name: `${M}duration`,
        value: seconds(chat),
        attributes: { ...INFERENCE, 'error.type': 'provider_unavailable' },
      },
    ])
    expect(chat.attributes['error.type']).toBe('provider_unavailable')
    expect(chat.status).toEqual({ code: SpanStatusCode.ERROR })
    expect(
      failed.measurements.filter((each) => each.name.startsWith(M) && each.name.includes('token')),
    ).toEqual([])

    // A complete reply with exact usage, then a run-level failure: a reply that calls no tool in
    // tool-only mode (tool_call_missing), an answer that is not JSON (output_invalid). The model
    // call succeeded, as its span says: its tokens are measured and its duration has no error.
    const exact = { inputTokens: 100, outputTokens: 20 }
    const scripted = (text: string) => fakeModel([reply([text], [], exact)], { id: 'prov:mod' })
    const output: OutputSchema = {
      schema: { type: 'object' },
      validate: { '~standard': { version: 1, vendor: 'test', validate: (value) => ({ value }) } },
    }
    const base = {
      name: 'reader',
      budget: { maxSteps: 5 },
      clock: fixedClock(0),
      ids: sequentialIds('lugos-'),
    }
    const tokens = (meter: ReturnType<typeof memoryMeter>) =>
      ['operation.input_tokens', 'operation.output_tokens', 'usage.input_tokens'].map((name) =>
        meter.of(`${M}${name}`).map((each) => each.value),
      )
    for (const [agent, code] of [
      [
        defineAgent({ ...base, model: scripted('No tool.'), tools: [tool('done')], endOn: 'done' }),
        'tool_call_missing',
      ],
      [defineAgent({ ...base, model: scripted('Not JSON.'), output }), 'output_invalid'],
    ] as const) {
      const ran = memoryMeter()
      const events = await collect(
        tracedAgent(agent, {
          tracer: memoryTracing().tracer,
          meter: ran.meter,
          clock: ticking(),
        }).run('Hi'),
      )
      expect(events.at(-1)).toMatchObject({ type: 'run.error', error: { code } })
      expect(ran.of(`${M}duration`).map((each) => each.attributes)).toEqual([INFERENCE])
      expect(tokens(ran)).toEqual([[100], [20], [100]])
    }

    // An incomplete reply with exact usage: the model call failed (model_incomplete on its
    // duration), and the tokens the provider counted are measured.
    const incomplete = memoryMeter()
    const cutShort = fakeModel(
      [
        [
          { type: 'text-delta', delta: 'Hal' },
          { type: 'finish', finishReason: { unified: 'length' }, usage: exact },
        ],
      ],
      { id: 'prov:mod' },
    )
    await collect(
      tracedAgent(agentOver(cutShort), {
        tracer: memoryTracing().tracer,
        meter: incomplete.meter,
        clock: ticking(),
      }).run('Hi'),
    )
    expect(incomplete.of(`${M}duration`).map((each) => each.attributes)).toEqual([
      { ...INFERENCE, 'error.type': 'model_incomplete' },
    ])
    expect(tokens(incomplete)).toEqual([[100], [20], [100]])
  })

  it('FR-GOV23: given the fake Meter, a run of two steps and three tool calls one ending with an error result, a run ending with run.error, a run interrupted on an approved write tool and resumed, and run attributes, a conversation id and a run id holding markers, when the runs are traced with meter, then the agent and tool instruments follow the agent and tool spans and no measurement holds a marker', async () => {
    const metered = memoryMeter()
    const tracing = memoryTracing()
    const options = {
      tracer: tracing.tracer,
      meter: metered.meter,
      clock: ticking(),
      runAttributes: () => ({ 'app.tenant': 'MARKER-attr' }),
    }
    const failing = tool('fail', () => toolError('tool_failed', 'broken'))
    const three = agentOver(
      fakeModel(
        [
          reply(
            [],
            [
              { callId: 'c1', name: 'first' },
              { callId: 'c2', name: 'second' },
              { callId: 'c3', name: 'fail' },
            ],
          ),
          reply(['Done.']),
        ],
        { id: 'prov:mod' },
      ),
      { tools: [tool('first'), tool('second'), failing], ids: sequentialIds('MARKER-run-') },
    )
    await collect(
      tracedAgent(three, options).run('Go', {
        conversation: { store: memoryConversationStore(), id: 'MARKER-conv' },
      }),
    )
    const spans = await tracing.spans()
    const agentSpan = only(spans, 'invoke_agent reader')
    expect(metered.of('gen_ai.invoke_agent.duration')).toEqual([
      { name: 'gen_ai.invoke_agent.duration', value: seconds(agentSpan), attributes: AGENT },
    ])
    expect(metered.of('gen_ai.invoke_agent.inference_calls')).toEqual([
      { name: 'gen_ai.invoke_agent.inference_calls', value: 2, attributes: AGENT },
    ])
    expect(metered.of('gen_ai.invoke_agent.tool_calls')).toEqual([
      { name: 'gen_ai.invoke_agent.tool_calls', value: 3, attributes: AGENT },
    ])
    const toolSet = (name: string) => ({ 'gen_ai.tool.name': name, 'gen_ai.agent.name': 'reader' })
    expect(metered.of('gen_ai.execute_tool.duration')).toEqual(
      ['first', 'second', 'fail'].map((name) => ({
        name: 'gen_ai.execute_tool.duration',
        value: seconds(only(spans, `execute_tool ${name}`)),
        attributes:
          name === 'fail' ? { ...toolSet(name), 'error.type': 'tool_failed' } : toolSet(name),
      })),
    )

    // A run that ends with run.error: a model stream cut before its finish.
    const cut = memoryMeter()
    const cutTracing = memoryTracing()
    const broken = agentOver(
      fakeModel([[{ type: 'text-delta', delta: 'Half' }]], { id: 'prov:mod' }),
    )
    await collect(
      tracedAgent(broken, { tracer: cutTracing.tracer, meter: cut.meter, clock: ticking() }).run(
        'Go',
      ),
    )
    expect(cut.of('gen_ai.invoke_agent.duration')).toEqual([
      {
        name: 'gen_ai.invoke_agent.duration',
        value: seconds(only(await cutTracing.spans(), 'invoke_agent reader')),
        attributes: { ...AGENT, 'error.type': 'model_incomplete' },
      },
    ])

    // A run paused on a write tool, then resumed approved: the resumed execution counts the
    // approved call in tool_calls and records no duration for it (its span is zero-length).
    const paused = memoryMeter()
    const publish: Tool = { ...tool('publish'), effect: 'write', needsApproval: true }
    const publisher = (model: ReturnType<typeof fakeModel>) =>
      tracedAgent(agentOver(model, { tools: [publish], ids: sequentialIds('MARKER-run-') }), {
        ...options,
        meter: paused.meter,
      })
    let interrupted: { state: SerializedRunState; requestId: string } | undefined
    const calling = fakeModel([reply([], [{ callId: 'p1', name: 'publish' }])], { id: 'prov:mod' })
    for (const event of await collect(publisher(calling).run('Publish'))) {
      if (event.type === 'interrupt') {
        interrupted = { state: event.state, requestId: event.request.requestId }
      }
    }
    if (interrupted === undefined) throw new Error('the run did not pause')
    const before = paused.measurements.length
    await collect(
      publisher(fakeModel([reply(['Published.'])], { id: 'prov:mod' })).run(undefined, {
        resume: interrupted.state,
        approvals: { [interrupted.requestId]: { answer: 'approved' } },
      }),
    )
    const resumed = paused.measurements.slice(before)
    expect(resumed.filter((each) => each.name === 'gen_ai.invoke_agent.tool_calls')).toEqual([
      { name: 'gen_ai.invoke_agent.tool_calls', value: 1, attributes: AGENT },
    ])
    expect(resumed.filter((each) => each.name === 'gen_ai.execute_tool.duration')).toEqual([])

    const recorded = JSON.stringify([
      ...metered.measurements,
      ...cut.measurements,
      ...paused.measurements,
    ])
    expect(recorded).not.toContain('MARKER')
  })
})
