// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-OT6 (ADR 0010, section 5): the pure fold `spans` of the domain, which the criterion names and
// which is not public, so the test lives with the unit tests that may import the domain, folding
// event sequences written out here; no SDK is involved.
import type { AgentEvent, SerializedRunState, StopReason } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { type SpanOp, spans, traceState } from '../../src/domain/spans.ts'
import { CONTENT_KEYS } from '../support/conventions.ts'

const state: SerializedRunState = {
  version: 1,
  runId: 'run-1',
  agent: 'reader',
  messages: [],
  step: 1,
  usage: { inputTokens: 0, outputTokens: 0 },
  pendingToolCalls: [],
  toolResults: [],
  approvals: [],
}
const started: AgentEvent = { type: 'run.started', runId: 'run-1', agent: 'reader', model: 'p:m' }
const step = (n: number): AgentEvent => ({ type: 'step.started', step: n })
const delta: AgentEvent = { type: 'text.delta', messageId: 'm1', delta: 'secret text' }
const usage = (estimated = false): AgentEvent => ({
  type: 'usage',
  usage: { inputTokens: 10, outputTokens: 5, ...(estimated && { estimated }) },
})
const call = (callId: string): AgentEvent => ({
  type: 'tool.call',
  call: { callId, name: 'lookup', input: '{"q":"secret"}' },
})
const result = (callId: string, kind: 'value' | 'error' | 'denied' = 'value'): AgentEvent => ({
  type: 'tool.result',
  result: {
    callId,
    name: 'lookup',
    kind,
    output: kind === 'value' ? { found: 'secret' } : { code: 'tool_failed', message: 'secret' },
  },
})
const finished = (stopReason: StopReason): AgentEvent => ({
  type: 'run.finished',
  stopReason,
  ...(stopReason === 'end' && { output: 'secret output' }),
})
const interrupt: AgentEvent = {
  type: 'interrupt',
  request: {
    requestId: 'req-1',
    reason: 'approval',
    call: { callId: 'c1', name: 'lookup', input: '{}' },
  },
  state,
}

const SEQUENCES: Record<string, readonly AgentEvent[]> = {
  end: [
    started,
    step(1),
    delta,
    usage(),
    call('c1'),
    result('c1'),
    step(2),
    delta,
    usage(),
    finished('end'),
  ],
  max_steps: [started, step(1), usage(), call('c1'), result('c1', 'error'), finished('max_steps')],
  budget: [started, step(1), delta, usage(), finished('budget')],
  denied: [
    started,
    step(1),
    usage(),
    { type: 'decision', hook: 'afterModel', decision: { kind: 'deny', reason: 'no' } },
    finished('denied'),
  ],
  aborted: [started, step(1), delta, usage(true), finished('aborted')],
  interrupted: [started, step(1), usage(), call('c1'), interrupt, finished('interrupted')],
  'run.error': [
    started,
    step(1),
    delta,
    { type: 'run.error', error: { name: 'LugosError', message: 'secret', code: 'provider_error' } },
  ],
  'parallel batch': [
    started,
    step(1),
    usage(),
    call('a'),
    call('b'),
    call('c'),
    result('b', 'denied'),
    result('c', 'error'),
    result('a'),
    step(2),
    usage(),
    finished('end'),
  ],
  resume: [
    started,
    result('c1'),
    step(2),
    { type: 'object.delta', messageId: 'm2', partial: {} },
    usage(),
    finished('end'),
  ],
  recovery: [started, usage(true), step(1), delta, usage(), finished('end')],
  'replayed run.started without model': [
    { type: 'run.started', runId: 'run-1', agent: 'reader' },
    interrupt,
    finished('interrupted'),
  ],
}

/** Folds `events` from a fresh state, reading time `1000 + index`. */
function fold(events: readonly AgentEvent[], content: 'none' | 'span') {
  let current = traceState({ content, input: 'secret input', conversation: 'conv-1' })
  const ops: SpanOp[] = []
  events.forEach((event, index) => {
    const before = structuredClone(current)
    const next = spans(current, event, 1000 + index)
    expect(current).toEqual(before)
    ops.push(...next.ops)
    current = next.state
  })
  return { state: current, ops }
}

describe('FR-OT6 the fold', () => {
  it("FR-OT6: given the fold spans of the domain and event sequences listed in the test, each terminal outcome (end, max_steps, budget, denied, aborted, interrupted, run.error), a parallel tool batch, a resume, a recovery whose usage comes before any step and a replayed run.started without model, when it folds them, then every started span is ended exactly once, ops hold no content unless content is 'span', and the fold is pure", () => {
    for (const [label, events] of Object.entries(SEQUENCES)) {
      for (const content of ['none', 'span'] as const) {
        const { ops } = fold(events, content)
        const starts = ops.filter((op) => op.op === 'start').map((op) => op.key)
        const ends = ops.filter((op) => op.op === 'end').map((op) => op.key)
        expect(starts.length, label).toBeGreaterThan(0)
        expect(new Set(starts).size, label).toBe(starts.length)
        expect([...ends].sort(), label).toEqual([...starts].sort())
        const closed = new Set<string>()
        for (const op of ops) {
          expect(closed.has(op.key), `${label}: ${op.op} ${op.key} after its end`).toBe(false)
          if (op.op === 'end') closed.add(op.key)
        }
        const text = JSON.stringify(ops)
        if (content === 'none') {
          for (const key of CONTENT_KEYS) expect(text, label).not.toContain(key)
          expect(text, label).not.toContain('secret')
        }
        expect(text, label).not.toContain('gen_ai.system_instructions')
        // Pure: the same input gives the same output.
        expect(fold(events, content), label).toEqual(fold(events, content))
      }
    }
    // The recovered usage before any step makes no chat span but counts in the totals.
    const recovery = fold(SEQUENCES.recovery ?? [], 'none').ops
    expect(recovery.filter((op) => op.op === 'start').map((op) => op.key)).toEqual([
      'agent',
      'chat:1',
    ])
    const agentEnd = recovery.find((op) => op.op === 'end' && op.key === 'agent')
    expect(agentEnd?.attributes).toMatchObject({
      'gen_ai.usage.input_tokens': 20,
      'gen_ai.usage.output_tokens': 10,
    })
    // The replayed run.started without a model gives neither the provider nor the model.
    const replayed = fold(SEQUENCES['replayed run.started without model'] ?? [], 'none').ops
    expect(JSON.stringify(replayed)).not.toMatch(/gen_ai\.(provider\.name|request\.model)/)
  })
})
