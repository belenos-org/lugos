// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// lugos-9tm.2: a clock that steps back gives durations of 0. The default clock reads the wall clock,
// which may step back (an NTP correction); the span and metric folds clamp each duration they
// compute to 0 rather than record a negative value. The folds of the domain, as fold.test.ts does.
import type { AgentEvent } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { metricFold } from '../../src/domain/metrics.ts'
import { type SpanOp, spans, traceState } from '../../src/domain/spans.ts'

const usage: AgentEvent = { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } }
const EVENTS: readonly AgentEvent[] = [
  { type: 'run.started', runId: 'run-1', agent: 'reader', model: 'p:m' },
  { type: 'step.started', step: 1 },
  { type: 'text.delta', messageId: 'm1', delta: 'a' },
  { type: 'text.delta', messageId: 'm1', delta: 'b' },
  usage,
  { type: 'tool.call', call: { callId: 'c1', name: 'lookup', input: '{}' } },
  { type: 'tool.result', result: { callId: 'c1', name: 'lookup', kind: 'value', output: {} } },
  { type: 'step.started', step: 2 },
  usage,
  { type: 'run.finished', stopReason: 'end', output: 'done' },
]
const DURATIONS = [
  'gen_ai.client.inference.duration',
  'gen_ai.client.inference.time_to_first_chunk',
  'gen_ai.client.inference.time_per_output_chunk',
  'gen_ai.invoke_agent.duration',
  'gen_ai.execute_tool.duration',
]

describe('a clock that steps back', () => {
  it('given a clock that steps back 100 ms at each event, when the span and metric folds fold a run with chunks, a tool call and two model calls, then every duration they compute is 0', () => {
    let state = traceState({ content: 'none' })
    const measure = metricFold()
    const ops: SpanOp[] = []
    const recorded = new Map<string, number[]>()
    EVENTS.forEach((event, index) => {
      const now = 10_000 - 100 * index
      const step = spans(state, event, now)
      state = step.state
      ops.push(...step.ops)
      for (const { name, value } of measure(event, now)) {
        if (DURATIONS.includes(name)) recorded.set(name, [...(recorded.get(name) ?? []), value])
      }
    })
    expect([...recorded.keys()].sort()).toEqual([...DURATIONS].sort())
    for (const [name, values] of recorded) expect(values, name).toEqual(values.map(() => 0))
    const first = ops.filter((op) => op.op === 'set').map((op) => op.attributes)
    expect(first).toEqual([{ 'gen_ai.response.time_to_first_chunk': 0 }])
  })
})
