// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: attach your agent id and a pseudonymous user id to your traces.
// The guide (docs/guides/otel.md, "A complete program") sets agentId and a user.hash from the
// run's context. This page shows which spans carry them, that lugos's own attributes win, and that
// without the options no identity is recorded.
import { defineAgent, type Tool } from '@lugos/core'
import { type TraceOptions, tracedAgent } from '@lugos/otel'
import { fakeModel } from '@lugos/testing'
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import { describe, expect, expectTypeOf, it } from 'vitest'

type Session = { readonly userHash: string }

/** Runs one traced support run with `identity`; returns its spans and the users its tool saw. */
async function tracedRun(identity: Omit<TraceOptions<Session>, 'tracer'>) {
  const seen: string[] = []
  const lookup: Tool<unknown, Session> = {
    name: 'lookup_order',
    description: "Look up the user's order.",
    inputSchema: { type: 'object' },
    effect: 'read',
    // The run's context reaches the tools through the traced agent, as through any agent.
    execute: (_input, { context }) => {
      seen.push(context.userHash)
      return { status: 'shipped' }
    },
  }
  const exporter = new InMemorySpanExporter()
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
  const agent = defineAgent<Session>({
    name: 'support',
    model: fakeModel([
      [
        { type: 'tool-call', callId: 'c1', name: 'lookup_order', input: '{}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'It has shipped.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ]),
    tools: [lookup],
    budget: { maxSteps: 4 },
  })
  const traced = tracedAgent(agent, { tracer: provider.getTracer('support-app'), ...identity })
  await traced.run('Where is my order?', { context: { userHash: 'u-9f3a' } }).result
  await provider.forceFlush()
  return { spans: exporter.getFinishedSpans(), seen }
}

describe('attach caller identity', () => {
  it("FR-OT7: given tracedAgent with agentId 'agent-7' and runAttributes giving user.hash and gen_ai.agent.name, when a run is traced, then every span has gen_ai.agent.id 'agent-7', the agent span has user.hash 'h1' and keeps lugos's gen_ai.agent.name; a run started without options gets them too; without the options no such attribute exists", async () => {
    const calls: unknown[] = []
    const { spans, seen } = await tracedRun({
      agentId: 'agent-7',
      // Called once per run with the run's options: here a hashed user id from its context,
      // never a name or an email address. lugos's own attributes overwrite any it repeats.
      runAttributes: (options) => {
        calls.push(options)
        expectTypeOf(options.context).toEqualTypeOf<Session | undefined>()
        return {
          'user.hash': options.context?.userHash === 'u-9f3a' ? 'h1' : 'other',
          'gen_ai.agent.name': 'x',
        }
      },
    })
    expect(calls).toEqual([{ context: { userHash: 'u-9f3a' } }])
    expect(seen).toEqual(['u-9f3a'])
    expect(spans.map((span) => span.name).sort()).toEqual([
      'chat model',
      'chat model',
      'execute_tool lookup_order',
      'invoke_agent support',
    ])
    for (const span of spans) expect(span.attributes['gen_ai.agent.id']).toBe('agent-7')
    const run = spans.find((span) => span.name === 'invoke_agent support')
    expect(run?.attributes['user.hash']).toBe('h1')
    expect(run?.attributes['gen_ai.agent.name']).toBe('support')
    for (const span of spans.filter((each) => each !== run)) {
      expect(span.attributes['user.hash']).toBeUndefined() // the agent span only
      expect(span.attributes['gen_ai.agent.name']).toBe('support')
    }

    // Without the options, lugos records no identity of its own.
    const anonymous = await tracedRun({})
    expect(anonymous.spans).toHaveLength(4)
    for (const span of anonymous.spans) {
      expect(span.attributes['gen_ai.agent.id']).toBeUndefined()
      expect(span.attributes['user.hash']).toBeUndefined()
    }

    // A run started without options, such as a nightly job, still gets the caller's attributes:
    // runAttributes is called with empty options.
    const exporter = new InMemorySpanExporter()
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
    const nightly = defineAgent<Session>({
      name: 'nightly',
      model: fakeModel([
        [
          { type: 'text-delta', delta: 'Nothing to report.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      budget: { maxSteps: 1 },
    })
    const given: unknown[] = []
    await tracedAgent(nightly, {
      tracer: provider.getTracer('support-app'),
      runAttributes: (options) => {
        given.push(options)
        return { 'user.hash': options.context?.userHash ?? 'anonymous' }
      },
    }).run('Summarise the day.').result
    await provider.forceFlush()
    expect(given).toEqual([{}])
    const job = exporter.getFinishedSpans().find((span) => span.name === 'invoke_agent nightly')
    expect(job?.attributes['user.hash']).toBe('anonymous')

    // Attribute values are strings, numbers or booleans; the type check is the assertion.
    // @ts-expect-error: an attribute value cannot be an object
    const _nested: TraceOptions<Session>['runAttributes'] = () => ({ user: { hash: 'h1' } })
  })
})
