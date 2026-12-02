// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-OT7 (ADR 0012, section 5): the caller's agent id on every span and the caller's run
// attributes on the agent span, which lugos's own attributes overwrite. FR-PD4's span half
// (ADR 0012, section 1): provider data reaches no span attribute, content recorded or not.
import type { ModelStreamPart } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { tracedAgent } from '../../src/index.ts'
import { agentOver, collect, memoryTracing, only, reply, tool } from '../support/tracing.ts'

const SIGNATURE = 'SIG-PROVIDER-DATA-5c1e'

/** The script of FR-PD1: provider data, text and a tool call, then a final text. */
function providerDataScript(): ModelStreamPart[][] {
  const first = reply(['Looking.'], [{ callId: 'call-1', name: 'lookup' }])
  return [
    [{ type: 'provider-data', source: 's/p:m', data: { sig: SIGNATURE } }, ...first],
    reply(['Done.']),
  ]
}

describe('FR-OT7 caller identity in traces', () => {
  it("FR-OT7: given tracedAgent with agentId 'agent-7' and runAttributes giving user.hash and gen_ai.agent.name, when a run is traced, then every span has gen_ai.agent.id 'agent-7', the agent span has user.hash 'h1' and keeps lugos's gen_ai.agent.name; without the options no such attribute exists", async () => {
    const seen: unknown[] = []
    const run = async (identity: boolean) => {
      const tracing = memoryTracing()
      const agent = agentOver(fakeModel(providerDataScript()), { tools: [tool('lookup')] })
      const traced = tracedAgent(agent, {
        tracer: tracing.tracer,
        ...(identity && {
          agentId: 'agent-7',
          runAttributes: (options) => {
            seen.push(options)
            return { 'user.hash': 'h1', 'gen_ai.agent.name': 'x' }
          },
        }),
      })
      const events = await collect(traced.run('Question', { context: { user: 'u1' } }))
      expect(events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })
      return tracing.spans()
    }

    const spans = await run(true)
    expect(spans.length).toBe(4)
    for (const span of spans) expect(span.attributes['gen_ai.agent.id']).toBe('agent-7')
    const root = only(spans, 'invoke_agent reader')
    expect(root.attributes['user.hash']).toBe('h1')
    expect(root.attributes['gen_ai.agent.name']).toBe('reader')
    for (const span of spans.filter((each) => each !== root)) {
      expect(span.attributes).not.toHaveProperty('user.hash')
    }
    expect(seen).toEqual([{ context: { user: 'u1' } }])

    const plain = await run(false)
    for (const span of plain) {
      expect(span.attributes).not.toHaveProperty('gen_ai.agent.id')
      expect(span.attributes).not.toHaveProperty('user.hash')
    }
  })
})

describe('FR-PD4 provider data in no span (the span half)', () => {
  it("FR-PD4: given the run of FR-PD1 traced with content 'span', when it ends, then no span attribute or span event holds the provider data", async () => {
    const tracing = memoryTracing()
    const agent = agentOver(fakeModel(providerDataScript()), { tools: [tool('lookup')] })
    const traced = tracedAgent(agent, { tracer: tracing.tracer, content: 'span' })
    const events = await collect(traced.run('Question'))
    expect(events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })
    const spans = await tracing.spans()
    expect(spans.length).toBe(4)
    for (const span of spans) {
      expect(JSON.stringify(span.attributes)).not.toContain(SIGNATURE)
      expect(JSON.stringify(span.events)).not.toContain(SIGNATURE)
    }
  })
})
