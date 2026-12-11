// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// lugos-9tm.6: a tool name the model made up is model output, unbounded. For a call refused as
// unknown_tool or tool_not_offered, the span is named `execute_tool` and `gen_ai.tool.name` is
// `_OTHER` on the span and on `gen_ai.execute_tool.duration`, so that span names and metric
// series stay bounded; the name the model gave is recorded, as `lugos.tool.requested_name`, only
// with content 'span'.
import { defineAgent, type Middleware, type Tool } from '@lugos/core'
import { fakeModel, seededRandom } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { tracedAgent } from '../../src/index.ts'
import { memoryMeter } from '../support/metrics.ts'
import { memoryTracing } from '../support/tracing.ts'

const tool = (name: string): Tool => ({
  name,
  description: `The ${name} tool.`,
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => ({ ok: true }),
})
const onlyA: Middleware = {
  prepareModel: (_ctx, request) => ({
    ...request,
    tools: request.tools.filter((spec) => spec.name === 'a'),
  }),
}

/** An agent with tools a and b, offering only a, whose model calls `names`, then answers. */
function calling(names: readonly string[]) {
  return defineAgent({
    name: 'reader',
    model: fakeModel([
      [
        ...names.map((name, index) => ({
          type: 'tool-call' as const,
          callId: `c${index + 1}`,
          name,
          input: '{}',
        })),
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'Done.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ]),
    tools: [tool('a'), tool('b')],
    middleware: [onlyA],
    budget: { maxSteps: 3 },
  })
}

const TOOL_DURATION = 'gen_ai.execute_tool.duration'

describe('tool-name cardinality', () => {
  it("given a model that calls a, a tool b that the step did not offer and a made-up tool, when the run is traced with a meter and content 'none', then the refused calls' spans are named execute_tool with gen_ai.tool.name _OTHER and their error code, their durations are labelled _OTHER, and no span or measurement holds the made-up name; with content 'span' it is recorded as lugos.tool.requested_name", async () => {
    for (const content of ['none', 'span'] as const) {
      const tracing = memoryTracing()
      const metrics = memoryMeter()
      const traced = tracedAgent(calling(['a', 'b', 'secret_tool_9']), {
        tracer: tracing.tracer,
        meter: metrics.meter,
        content,
      })
      await traced.run('Go').result
      const tools = (await tracing.spans()).filter((span) => span.name.startsWith('execute_tool'))
      const byCall = Object.fromEntries(
        tools.map((span) => [String(span.attributes['gen_ai.tool.call.id']), span]),
      )
      expect(byCall.c1?.name).toBe('execute_tool a')
      expect(byCall.c1?.attributes['gen_ai.tool.name']).toBe('a')
      for (const [id, code, requested] of [
        ['c2', 'tool_not_offered', 'b'],
        ['c3', 'unknown_tool', 'secret_tool_9'],
      ] as const) {
        const span = byCall[id]
        expect(span?.name, id).toBe('execute_tool')
        expect(span?.attributes['gen_ai.tool.name'], id).toBe('_OTHER')
        expect(span?.attributes['error.type'], id).toBe(code)
        expect(span?.attributes['lugos.tool.requested_name'], id).toBe(
          content === 'span' ? requested : undefined,
        )
      }
      const labels = metrics.of(TOOL_DURATION).map((each) => each.attributes?.['gen_ai.tool.name'])
      expect(labels.sort()).toEqual(['_OTHER', '_OTHER', 'a'])
      if (content === 'none') {
        const recorded = JSON.stringify([
          tools.map((span) => [span.name, span.attributes]),
          metrics.measurements,
        ])
        expect(recorded).not.toContain('secret_tool_9')
      }
    }
  })

  it('given 50 runs whose model calls a random made-up tool name, when they are traced with a meter, then the tool spans have one name and the tool durations one label set', async () => {
    const random = seededRandom(9)
    const tracing = memoryTracing()
    const metrics = memoryMeter()
    for (let run = 0; run < 50; run += 1) {
      const length = random.int(1, 64)
      const name = Array.from({ length }, () => String.fromCharCode(random.int(33, 126))).join('')
      await tracedAgent(calling([`x${name}`]), {
        tracer: tracing.tracer,
        meter: metrics.meter,
      }).run('Go').result
    }
    const spans = await tracing.spans()
    const names = new Set(
      spans.filter((span) => span.attributes['gen_ai.tool.call.id']).map((span) => span.name),
    )
    expect([...names]).toEqual(['execute_tool'])
    const sets = new Set(metrics.of(TOOL_DURATION).map((each) => JSON.stringify(each.attributes)))
    expect(sets.size).toBe(1)
  })
})
