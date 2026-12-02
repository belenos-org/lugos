// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: attach your agent id and a pseudonymous user id to your traces.
// The guide (docs/guides/otel.md, "A complete program") sets agentId and a user.hash from the
// run's context. This page shows which spans carry them, that lugos's own attributes win, and that
// without the options no identity is recorded.
import { defineAgent, type Tool } from '@lugos/core'
import { type TraceOptions, tracedAgent } from '@lugos/otel'
import { fakeModel } from '@lugos/testing'
import {
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace'
import { describe, expect, expectTypeOf, it } from 'vitest'

type Session = { readonly userHash: string }

const lookup: Tool<unknown, Session> = {
  name: 'lookup_order',
  description: 'Look up an order.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => ({ status: 'shipped' }),
}

/** Runs one traced support run with `identity`, and returns its spans. */
async function tracedRun(identity: Omit<TraceOptions<Session>, 'tracer'>): Promise<ReadableSpan[]> {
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
  return exporter.getFinishedSpans()
}

describe('attach caller identity', () => {
  it("FR-OT7: given tracedAgent with agentId 'agent-7' and runAttributes giving user.hash and gen_ai.agent.name, when a run is traced, then every span has gen_ai.agent.id 'agent-7', the agent span has user.hash 'h1' and keeps lugos's gen_ai.agent.name; without the options no such attribute exists", async () => {
    const calls: unknown[] = []
    const spans = await tracedRun({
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
    for (const span of await tracedRun({})) {
      expect(span.attributes['gen_ai.agent.id']).toBeUndefined()
      expect(span.attributes['user.hash']).toBeUndefined()
    }

    // Attribute values are strings, numbers or booleans.
    // @ts-expect-error: an attribute value cannot be an object
    const nested: TraceOptions<Session>['runAttributes'] = () => ({ user: { hash: 'h1' } })
    expect(nested).toBeTypeOf('function')
  })
})
